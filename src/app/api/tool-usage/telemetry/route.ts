import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { dispatchPushToUsers } from '@/lib/web-push';

/**
 * Endpoint Kesiapan Integrasi Dashcam (Tahap Pengembangan Lanjutan)
 * Menerima stempel waktu pemakaian riil (usageStartAt -> usageEndAt) dari sistem kamera/sensor mesin
 * secara idempoten melalui externalEventId.
 */
export async function GET(request: Request) {
  const session = await getSession();
  const configuredKey = process.env.DASHCAM_TELEMETRY_KEY?.trim();
  const headerKey = request.headers.get('x-telemetry-key')?.trim();

  const authorizedByKey = Boolean(configuredKey && headerKey && configuredKey === headerKey);
  const authorizedByAdmin = Boolean(session && session.role !== 'OPERATOR');

  if (!authorizedByKey && !authorizedByAdmin) {
    return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
  }

  const recentTelemetry = await prisma.toolUsageLog.findMany({
    where: { trackingSource: 'DASHCAM' },
    include: {
      toolUnit: { select: { unitCode: true, maxLifeMinutes: true, remainingLifeMinutes: true } },
      employee: { select: { nik: true, employeeCode: true, name: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });

  return NextResponse.json({
    endpoint: '/api/tool-usage/telemetry',
    method: 'POST',
    auth: 'Header x-telemetry-key (DASHCAM_TELEMETRY_KEY) atau sesi Admin aktif',
    expectedPayload: {
      unitCode: 'TOL-001-U01',
      usageStartAt: 'ISO-8601 DateTime',
      usageEndAt: 'ISO-8601 DateTime',
      externalEventId: 'Unique Event ID dari Dashcam',
      employeeNik: 'Opsional (16 digit NIK atau EMP-XXXX)',
      notes: 'Opsional',
    },
    data: recentTelemetry,
  });
}

export async function POST(request: Request) {
  try {
    const configuredKey = process.env.DASHCAM_TELEMETRY_KEY?.trim();
    const headerKey = request.headers.get('x-telemetry-key')?.trim();
    const session = await getSession();

    const authorizedByKey = Boolean(configuredKey && headerKey && configuredKey === headerKey);
    const authorizedByAdmin = Boolean(session && session.role !== 'OPERATOR');

    if (!authorizedByKey && !authorizedByAdmin) {
      return NextResponse.json(
        { error: 'Otorisasi telemetri gagal. Sertakan x-telemetry-key yang valid atau sesi Admin.' },
        { status: 401 }
      );
    }

    const body = await request.json();
    const {
      unitCode,
      usageStartAt,
      usageEndAt,
      externalEventId,
      employeeNik,
      notes,
    } = body as {
      unitCode?: string;
      usageStartAt?: string;
      usageEndAt?: string;
      externalEventId?: string;
      employeeNik?: string;
      notes?: string;
    };

    if (!unitCode || !usageStartAt || !usageEndAt || !externalEventId) {
      return NextResponse.json(
        {
          error: 'Field unitCode, usageStartAt, usageEndAt, dan externalEventId wajib diisi.',
        },
        { status: 400 }
      );
    }

    const startDt = new Date(usageStartAt);
    const endDt = new Date(usageEndAt);
    if (isNaN(startDt.getTime()) || isNaN(endDt.getTime()) || endDt.getTime() < startDt.getTime()) {
      return NextResponse.json(
        { error: 'Rentang waktu usageStartAt dan usageEndAt tidak valid.' },
        { status: 400 }
      );
    }

    const cleanEventId = String(externalEventId).trim();
    const existingLog = await prisma.toolUsageLog.findUnique({
      where: { externalEventId: cleanEventId },
    });
    if (existingLog) {
      return NextResponse.json({
        success: true,
        idempotentReplay: true,
        data: existingLog,
      });
    }

    const cleanUnitCode = String(unitCode).trim().toUpperCase();
    const unit = await prisma.toolUnit.findFirst({
      where: {
        OR: [{ unitCode: cleanUnitCode }, { supplierCode: cleanUnitCode }],
      },
      include: {
        tool: true,
        loanItems: {
          where: { status: 'DIPINJAM' },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
    });

    if (!unit) {
      return NextResponse.json(
        { error: `Unit tool "${cleanUnitCode}" tidak ditemukan.` },
        { status: 404 }
      );
    }

    let resolvedEmployeeId: string | null = null;
    if (employeeNik) {
      const cleanEmpLookup = String(employeeNik).trim();
      const emp = await prisma.employee.findFirst({
        where: {
          OR: [
            { nik: cleanEmpLookup },
            { employeeCode: cleanEmpLookup.toUpperCase() },
          ],
        },
      });
      if (emp) resolvedEmployeeId = emp.id;
    }
    const activeLoanItem = unit.loanItems[0] || null;
    if (!resolvedEmployeeId && activeLoanItem) {
      resolvedEmployeeId = activeLoanItem.currentHolderId || null;
    }

    const usedMinutes = Math.max(0, Math.round((endDt.getTime() - startDt.getTime()) / 60000));

    const created = await prisma.$transaction(async (tx) => {
      const remainingAfter = Math.max(0, unit.remainingLifeMinutes - usedMinutes);
      await tx.toolUnit.update({
        where: { id: unit.id },
        data: {
          usedLifeMinutes: { increment: usedMinutes },
          remainingLifeMinutes: remainingAfter,
        },
      });

      const log = await tx.toolUsageLog.create({
        data: {
          toolUnitId: unit.id,
          employeeId: resolvedEmployeeId,
          loanTransactionId: activeLoanItem?.loanTransactionId || null,
          loanItemId: activeLoanItem?.id || null,
          usedMinutes,
          remainingAfter,
          usageStartAt: startDt,
          usageEndAt: endDt,
          isUnused: usedMinutes === 0,
          trackingSource: 'DASHCAM',
          externalEventId: cleanEventId,
          actionType: 'DASHCAM_TELEMETRY',
          notes: notes?.trim() || `Telemetri otomatis Dashcam (${cleanEventId})`,
        },
      });

      const alertPct = unit.tool.lifeAlertPercent || 15;
      const pctLeft = unit.maxLifeMinutes > 0 ? (remainingAfter / unit.maxLifeMinutes) * 100 : 100;
      let isCriticalLife = false;
      if (pctLeft <= alertPct) {
        isCriticalLife = true;
        await tx.notification.create({
          data: {
            title: `Umur Pakai Kritis (Dashcam): ${unit.unitCode}`,
            message: `Telemetri Dashcam mencatat sisa umur pakai ${unit.unitCode} tinggal ${remainingAfter} menit (${pctLeft.toFixed(0)}%).`,
            type: 'DANGER',
            targetRole: 'ADMIN',
            link: '/scan-tool',
          },
        });
      }

      return { log, remainingAfter, pctLeft, isCriticalLife };
    });

    if (created.isCriticalLife) {
      await dispatchPushToUsers({
        targetRoles: ['ADMIN', 'SUPER_ADMIN'],
        payload: {
          title: `Umur Tool Kritis Telemetri (${unit.unitCode})`,
          body: `Sisa umur pakai ${unit.unitCode} tinggal ${created.remainingAfter} menit (${created.pctLeft.toFixed(0)}%).`,
          url: '/scan-tool',
          tag: `crit-tel-${unit.unitCode}`,
          urgent: true,
        },
      });
    }

    return NextResponse.json({ success: true, data: created.log });
  } catch (err) {
    return NextResponse.json(
      { error: 'Gagal memproses telemetri Dashcam: ' + String(err) },
      { status: 500 }
    );
  }
}
