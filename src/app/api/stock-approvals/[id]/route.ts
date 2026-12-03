import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireActiveSession } from '@/lib/auth';
import {
  applyInventoryTotalStockTx,
  applyToolTotalStockTx,
  deleteInventoryTx,
  deleteToolTx,
} from '@/lib/stock-ledger';

type ReviewAction = 'APPROVE' | 'REJECT' | 'CANCEL';

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireActiveSession(['SUPER_ADMIN', 'ADMIN']);
    if (auth.response) return auth.response;
    const session = auth.session;

    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || '') as ReviewAction;
    const note = typeof body?.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 500) : null;

    if (!['APPROVE', 'REJECT', 'CANCEL'].includes(action)) {
      return NextResponse.json({ error: 'Aksi persetujuan tidak dikenali.' }, { status: 400 });
    }
    if ((action === 'APPROVE' || action === 'REJECT') && session.role !== 'SUPER_ADMIN') {
      return NextResponse.json(
        { error: 'Hanya Super Admin yang dapat menyetujui atau menolak pengajuan stok.' },
        { status: 403 }
      );
    }
    if (action === 'REJECT' && !note) {
      return NextResponse.json({ error: 'Alasan penolakan wajib diisi.' }, { status: 400 });
    }

    const result = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;
      const approval = await tx.stockApproval.findUnique({ where: { id } });
      if (!approval) throw new Error('NOT_FOUND:Pengajuan tidak ditemukan.');
      if (approval.status !== 'MENUNGGU_SUPER_ADMIN') {
        throw new Error('VALIDATION:Pengajuan ini sudah diproses sebelumnya.');
      }

      if (action === 'CANCEL') {
        if (session.role !== 'SUPER_ADMIN' && approval.requestedById !== session.id) {
          throw new Error('VALIDATION:Hanya pengaju atau Super Admin yang dapat membatalkan pengajuan ini.');
        }
        const updated = await tx.stockApproval.update({
          where: { id },
          data: {
            status: 'DIBATALKAN',
            reviewedById: session.id,
            reviewedByName: session.name || 'Admin',
            reviewedAt: new Date(),
            reviewNote: note,
          },
        });
        await tx.auditLog.create({
          data: {
            action: 'BATAL_PERSETUJUAN_STOK',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Membatalkan pengajuan ${approval.requestNumber} (${approval.itemCode}).`,
          },
        });
        return { approval: updated, message: `Pengajuan ${approval.requestNumber} dibatalkan.` };
      }

      if (action === 'REJECT') {
        const updated = await tx.stockApproval.update({
          where: { id },
          data: {
            status: 'DITOLAK',
            reviewedById: session.id,
            reviewedByName: session.name || 'Super Admin',
            reviewedAt: new Date(),
            reviewNote: note,
          },
        });
        await tx.notification.create({
          data: {
            title: 'Pengajuan Stok Ditolak',
            message: `${approval.requestNumber} (${approval.itemCode}) ditolak Super Admin: ${note}`,
            type: 'STOCK',
            targetRole: 'ADMIN',
            link: '/stock-control',
          },
        });
        await tx.auditLog.create({
          data: {
            action: 'TOLAK_PERSETUJUAN_STOK',
            adminId: session.id,
            adminName: session.name || 'Super Admin',
            details: `Menolak pengajuan ${approval.requestNumber} (${approval.itemCode}). Alasan: ${note}`,
          },
        });
        return { approval: updated, message: `Pengajuan ${approval.requestNumber} ditolak.` };
      }

      // APPROVE: eksekusi perubahan stok atas nama pengaju, dengan jejak persetujuan Super Admin.
      const actor = { id: approval.requestedById || null, name: approval.requestedByName, role: 'ADMIN' };
      const approvalRef = { approvalId: approval.id, approvedByName: session.name || 'Super Admin' };
      const reasonNote = `${approval.reason}${note ? ` · Catatan Super Admin: ${note}` : ''}`;
      const itemId = approval.itemType === 'TOOL' ? approval.toolId : approval.inventoryId;
      if (!itemId) throw new Error('VALIDATION:Data item pada pengajuan tidak lengkap.');

      let execMessage = '';
      if (approval.requestType === 'HAPUS_ITEM') {
        const outcome =
          approval.itemType === 'TOOL'
            ? await deleteToolTx(tx, itemId, { actor, notes: reasonNote, approval: approvalRef })
            : await deleteInventoryTx(tx, itemId, { actor, notes: reasonNote, approval: approvalRef });
        if (outcome.status !== 200) {
          throw new Error(`VALIDATION:${outcome.error || 'Item tidak dapat dihapus saat ini.'}`);
        }
        execMessage = outcome.message || 'Item dihapus.';
      } else {
        if (approval.targetStock === null) throw new Error('VALIDATION:Target stok pengajuan tidak valid.');
        const ctx = { actor, source: 'PENGURANGAN_STOK' as const, notes: reasonNote, approval: approvalRef };
        if (approval.itemType === 'TOOL') {
          await applyToolTotalStockTx(tx, itemId, approval.targetStock, ctx);
        } else {
          await applyInventoryTotalStockTx(tx, itemId, approval.targetStock, ctx);
        }
        execMessage = `Stok ${approval.itemCode} kini ${approval.targetStock}.`;
      }

      const updated = await tx.stockApproval.update({
        where: { id },
        data: {
          status: 'DISETUJUI',
          reviewedById: session.id,
          reviewedByName: session.name || 'Super Admin',
          reviewedAt: new Date(),
          reviewNote: note,
        },
      });
      await tx.notification.create({
        data: {
          title: 'Pengajuan Stok Disetujui',
          message: `${approval.requestNumber} (${approval.itemCode}) disetujui Super Admin. ${execMessage}`,
          type: 'STOCK',
          targetRole: 'ADMIN',
          link: '/stock-control',
        },
      });
      await tx.auditLog.create({
        data: {
          action: 'SETUJUI_PERSETUJUAN_STOK',
          adminId: session.id,
          adminName: session.name || 'Super Admin',
          details: `Menyetujui pengajuan ${approval.requestNumber} (${approval.itemCode}). ${execMessage}`,
        },
      });
      return { approval: updated, message: `Pengajuan ${approval.requestNumber} disetujui. ${execMessage}` };
    });

    return NextResponse.json({ success: true, data: result.approval, message: result.message });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    if (rawMsg.startsWith('NOT_FOUND:')) {
      return NextResponse.json({ error: rawMsg.slice('NOT_FOUND:'.length) }, { status: 404 });
    }
    if (rawMsg.startsWith('VALIDATION:')) {
      return NextResponse.json({ error: rawMsg.slice('VALIDATION:'.length) }, { status: 400 });
    }
    console.error('[api/stock-approvals/[id] PATCH]', err);
    return NextResponse.json({ error: 'Gagal memproses pengajuan stok.' }, { status: 500 });
  }
}
