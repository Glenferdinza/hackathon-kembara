import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { dispatchPushToUsers } from '@/lib/web-push';
import { nextSequentialDocNumberTx } from '@/lib/doc-number';
import { recordStockMovementTx } from '@/lib/stock-ledger';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.mustChangePassword) {
      return NextResponse.json(
        { error: 'Wajib mengganti kata sandi awal sebelum mengakses sistem.' },
        { status: 403 }
      );
    }

    const { id } = await context.params;
    const body = await request.json();
    const { action, assignments, rejectionReason } = body;

    const existingReq = await prisma.loanRequest.findUnique({
      where: { id },
      include: {
        employee: true,
        items: {
          include: {
            tool: true,
            inventory: true,
          },
        },
      },
    });

    if (!existingReq) {
      return NextResponse.json({ error: 'Permintaan peminjaman tidak ditemukan.' }, { status: 404 });
    }

    // 1. ADMIN_PREPARE: Toolman memindai Barcode unit tool & klik OK / Siap Diambil
    if (action === 'ADMIN_PREPARE') {
      if (session.role === 'OPERATOR') {
        return NextResponse.json({ error: 'Hanya Toolman / Admin yang dapat menyiapkan barang.' }, { status: 403 });
      }
      if (existingReq.status !== 'MENUNGGU_ADMIN') {
        return NextResponse.json(
          { error: `Request berstatus "${existingReq.status}" dan tidak dapat diproses ulang.` },
          { status: 400 }
        );
      }

      const assignmentMap = new Map<string, string[]>();
      if (Array.isArray(assignments)) {
        for (const a of assignments) {
          if (a.requestItemId && Array.isArray(a.unitIds)) {
            assignmentMap.set(a.requestItemId, a.unitIds);
          }
        }
      }

      // Validasi seluruh item TOOL non-habis-pakai wajib memiliki unit barcode sejumlah requestedQty
      const allAssignedUnitIds: string[] = [];
      for (const item of existingReq.items) {
        if (item.itemType === 'TOOL' && !item.tool?.isConsumable) {
          const unitIds = assignmentMap.get(item.id) || [];
          if (unitIds.length !== item.requestedQty) {
            return NextResponse.json(
              {
                error: `Item "${item.tool?.name}" membutuhkan scan tepat ${item.requestedQty} unit barcode (baru terpindai ${unitIds.length}).`,
              },
              { status: 400 }
            );
          }
          const uniqueSet = new Set(unitIds);
          if (uniqueSet.size !== unitIds.length) {
            return NextResponse.json(
              { error: `Terdapat duplikasi scan unit barcode pada item "${item.tool?.name}".` },
              { status: 400 }
            );
          }
          allAssignedUnitIds.push(...unitIds);
        }
      }

      const updated = await prisma.$transaction(async (tx) => {
        const claimed = await tx.loanRequest.updateMany({
          where: { id, status: 'MENUNGGU_ADMIN' },
          data: {
            status: 'SIAP_DIAMBIL',
            adminId: session.id,
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Request ini sudah diproses atau dibatalkan.');
        }

        // Serialisasi pengecekan stok & reservasi per master tool/inventaris
        const lockCatalogIds = Array.from(
          new Set(
            existingReq.items
              .map((it) => it.inventoryId || it.toolId || '')
              .filter(Boolean)
          )
        ).sort();
        for (const catalogId of lockCatalogIds) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${catalogId}))`;
        }

        // Verifikasi & kunci seluruh ToolUnit yang discan Admin/Toolman (kecuali barang habis pakai)
        for (const item of existingReq.items) {
          if (item.itemType === 'TOOL' && item.tool?.isConsumable && item.toolId) {
            const tool = await tx.tool.findUnique({ where: { id: item.toolId } });
            if (!tool || tool.status !== 'AKTIF') {
              throw new Error(`Barang "${item.tool?.name || '-'}" tidak aktif atau tidak ditemukan.`);
            }
            if (tool.availableStock < item.requestedQty) {
              throw new Error(
                `Stok "${tool.name}" tidak mencukupi untuk disiapkan (tersedia ${tool.availableStock}, diminta ${item.requestedQty}).`
              );
            }
          } else if (item.itemType === 'TOOL') {
            const unitIds = assignmentMap.get(item.id) || [];
            const dbUnits = await tx.toolUnit.findMany({
              where: { id: { in: unitIds } },
            });

            if (dbUnits.length !== unitIds.length) {
              throw new Error('Sebagian kode unit barcode tidak ditemukan di database.');
            }
            for (const u of dbUnits) {
              if (u.toolId !== item.toolId) {
                throw new Error(`Unit ${u.unitCode} bukan milik perkakas "${item.tool?.name}".`);
              }
              if (u.status !== 'TERSEDIA') {
                throw new Error(`Unit ${u.unitCode} tidak tersedia (status saat ini: ${u.status}).`);
              }
            }

            const lockedUnits = await tx.toolUnit.updateMany({
              where: { id: { in: unitIds }, status: 'TERSEDIA' },
              data: { status: 'DISIAPKAN' },
            });
            if (lockedUnits.count !== unitIds.length) {
              throw new Error('Sebagian unit barcode baru saja diproses oleh transaksi lain.');
            }

            await tx.loanRequestItem.update({
              where: { id: item.id },
              data: { assignedUnitIds: JSON.stringify(unitIds) },
            });
          } else if (item.itemType === 'INVENTORY' && item.inventoryId) {
            const inv = await tx.inventory.findUnique({ where: { id: item.inventoryId } });
            if (!inv || inv.status !== 'AKTIF') {
              throw new Error(`Inventaris "${item.inventory?.name || '-'}" tidak aktif atau tidak ditemukan.`);
            }
            const reservedAgg = await tx.loanRequestItem.aggregate({
              where: {
                itemType: 'INVENTORY',
                inventoryId: item.inventoryId,
                loanRequest: {
                  status: 'SIAP_DIAMBIL',
                  id: { not: existingReq.id },
                },
              },
              _sum: { requestedQty: true },
            });
            const reservedQty = reservedAgg._sum.requestedQty || 0;
            const effectiveAvail = Math.max(0, inv.availableStock - reservedQty);
            if (effectiveAvail < item.requestedQty) {
              throw new Error(
                `Stok "${inv.name}" tidak mencukupi untuk disiapkan (tersedia ${inv.availableStock}${
                  reservedQty > 0 ? `, ${reservedQty} unit dikunci antrean lain` : ''
                }, diminta ${item.requestedQty}).`
              );
            }
          }
        }

        const reqUpdated = await tx.loanRequest.findUnique({ where: { id } });

        await tx.notification.create({
          data: {
            title: `Barang Siap Diambil (${existingReq.requestNumber})`,
            message: `Admin ${session.name} telah menyiapkan unit barcode yang Anda ajukan. Cek fisik & klik Terima di portal Anda.`,
            type: 'INFO',
            targetRole: 'OPERATOR',
            employeeId: existingReq.employeeId,
            link: '/operator',
          },
        });

        await tx.auditLog.create({
          data: {
            action: 'SIAPKAN_REQUEST_PINJAM',
            adminId: session.id,
            adminName: session.name || 'Admin',
            details: `Admin menyiapkan request ${existingReq.requestNumber} untuk ${existingReq.employee.name} (${allAssignedUnitIds.length} unit barcode dipindai).`,
          },
        });

        return reqUpdated;
      });

      await dispatchPushToUsers({
        employeeIds: [existingReq.employeeId],
        payload: {
          title: `Barang Siap Diambil (${existingReq.requestNumber})`,
          body: `Admin ${session.name} telah menyiapkan barang Anda. Cek fisik dan klik Terima di Portal Operator.`,
          url: '/operator',
          tag: `req-ready-${existingReq.requestNumber}`,
          urgent: true,
        },
      });

      return NextResponse.json({ success: true, data: updated });
    }

    // 2. ADMIN_REJECT: Admin menolak pengajuan sebelum disiapkan
    if (action === 'ADMIN_REJECT') {
      if (session.role === 'OPERATOR') {
        return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
      }
      if (existingReq.status !== 'MENUNGGU_ADMIN') {
        return NextResponse.json({ error: 'Status request sudah tidak dapat ditolak.' }, { status: 400 });
      }

      const updated = await prisma.$transaction(async (tx) => {
        const claimed = await tx.loanRequest.updateMany({
          where: { id, status: 'MENUNGGU_ADMIN' },
          data: {
            status: 'DITOLAK',
            adminId: session.id,
            rejectionReason: rejectionReason?.trim() || 'Ditolak oleh Toolman',
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Status request sudah berubah dan tidak dapat ditolak.');
        }
        const res = await tx.loanRequest.findUnique({ where: { id } });

        await tx.notification.create({
          data: {
            title: `Request Ditolak (${existingReq.requestNumber})`,
            message: rejectionReason?.trim() || 'Permintaan pinjam Anda ditolak oleh Toolman.',
            type: 'WARNING',
            targetRole: 'OPERATOR',
            employeeId: existingReq.employeeId,
            link: '/operator',
          },
        });

        return res;
      });

      await dispatchPushToUsers({
        employeeIds: [existingReq.employeeId],
        payload: {
          title: `Request Ditolak (${existingReq.requestNumber})`,
          body: rejectionReason?.trim() || 'Permintaan pinjam Anda ditolak oleh Toolman.',
          url: '/operator',
          tag: `req-reject-${existingReq.requestNumber}`,
          urgent: false,
        },
      });

      return NextResponse.json({ success: true, data: updated });
    }

    // 3. OPERATOR_ACCEPT: Operator mengecek fisik & klik Terima -> resmi menjadi LoanTransaction DIPINJAM
    if (action === 'OPERATOR_ACCEPT') {
      if (session.role === 'OPERATOR' && existingReq.employeeId !== session.employeeId) {
        return NextResponse.json({ error: 'Anda hanya dapat mengonfirmasi request milik Anda sendiri.' }, { status: 403 });
      }
      if (existingReq.status !== 'SIAP_DIAMBIL') {
        return NextResponse.json(
          { error: 'Barang belum berstatus SIAP_DIAMBIL oleh Toolman.' },
          { status: 400 }
        );
      }

      const result = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

        const freshReq = await tx.loanRequest.findUnique({
          where: { id },
          include: {
            employee: true,
            items: { include: { tool: true, inventory: true } },
          },
        });
        if (!freshReq || freshReq.status !== 'SIAP_DIAMBIL') {
          throw new Error('Request ini sudah diterima, ditolak, atau dibatalkan sebelumnya.');
        }

        const lockCatalogIds = Array.from(
          new Set(freshReq.items.map((it) => it.inventoryId || it.toolId || '').filter(Boolean))
        ).sort();
        for (const catalogId of lockCatalogIds) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${catalogId}))`;
        }

        const claimed = await tx.loanRequest.updateMany({
          where: { id, status: 'SIAP_DIAMBIL' },
          data: { status: 'DITERIMA' },
        });
        if (claimed.count !== 1) {
          throw new Error('Request ini sudah diterima, ditolak, atau dibatalkan sebelumnya.');
        }

        const transactionNumber = await nextSequentialDocNumberTx(tx, 'LOAN');
        const loanItemsToCreate: Array<{
          itemType: string;
          toolId?: string | null;
          toolUnitId?: string | null;
          inventoryId?: string | null;
          currentHolderId: string;
          quantity: number;
          returnedQuantity?: number;
          status: string;
        }> = [];

        for (const reqItem of freshReq.items) {
          if (reqItem.itemType === 'TOOL' && reqItem.toolId) {
            const tool = await tx.tool.findUnique({ where: { id: reqItem.toolId } });
            if (!tool || tool.status !== 'AKTIF') {
              throw new Error(`Tool "${tool?.name || '-'}" sudah dinonaktifkan atau tidak ditemukan.`);
            }

            if (tool.isConsumable) {
              if (tool.availableStock < reqItem.requestedQty) {
                throw new Error(`Stok "${tool.name}" tidak mencukupi untuk diserahterimakan.`);
              }
              await tx.tool.update({
                where: { id: tool.id },
                data: {
                  availableStock: { decrement: reqItem.requestedQty },
                  totalStock: { decrement: reqItem.requestedQty },
                },
              });
              await recordStockMovementTx(tx, {
                itemType: 'TOOL',
                itemId: tool.id,
                itemCode: tool.code,
                itemName: tool.name,
                source: 'PEMAKAIAN_HABIS_PAKAI',
                stockBefore: tool.totalStock,
                stockAfter: tool.totalStock - reqItem.requestedQty,
                notes: `Pengambilan habis pakai (${freshReq.requestNumber}) oleh ${freshReq.employee.name}`,
                actor: { id: session.id, name: session.name || 'Toolman', role: session.role },
              });
              loanItemsToCreate.push({
                itemType: 'TOOL',
                toolId: tool.id,
                currentHolderId: freshReq.employeeId,
                quantity: reqItem.requestedQty,
                returnedQuantity: reqItem.requestedQty,
                status: 'SELESAI',
              });
              continue;
            }

            let unitIds: string[] = [];
            try {
              unitIds = reqItem.assignedUnitIds ? JSON.parse(reqItem.assignedUnitIds) : [];
            } catch {
              unitIds = [];
            }
            if (unitIds.length !== reqItem.requestedQty) {
              throw new Error('Data unit barcode yang disiapkan tidak lengkap.');
            }

            if (tool.availableStock < unitIds.length) {
              throw new Error(`Stok "${tool.name}" tidak mencukupi untuk diserahterimakan.`);
            }

            await tx.tool.update({
              where: { id: tool.id },
              data: {
                availableStock: { decrement: unitIds.length },
                borrowedStock: { increment: unitIds.length },
              },
            });

            const unitUpdated = await tx.toolUnit.updateMany({
              where: { id: { in: unitIds }, status: 'DISIAPKAN' },
              data: { status: 'DIPINJAM' },
            });
            if (unitUpdated.count !== unitIds.length) {
              throw new Error('Sebagian unit barcode tidak lagi berstatus DISIAPKAN.');
            }

            for (const uid of unitIds) {
              loanItemsToCreate.push({
                itemType: 'TOOL',
                toolId: tool.id,
                toolUnitId: uid,
                currentHolderId: freshReq.employeeId,
                quantity: 1,
                status: 'DIPINJAM',
              });
            }
          } else if (reqItem.itemType === 'INVENTORY' && reqItem.inventoryId) {
            const inv = await tx.inventory.findUnique({ where: { id: reqItem.inventoryId } });
            if (!inv || inv.status !== 'AKTIF') {
              throw new Error(`Inventaris "${inv?.name || '-'}" sudah dinonaktifkan atau tidak ditemukan.`);
            }
            if (inv.availableStock < reqItem.requestedQty) {
              throw new Error(`Stok "${inv.name}" tidak mencukupi.`);
            }

            await tx.inventory.update({
              where: { id: inv.id },
              data: {
                availableStock: { decrement: reqItem.requestedQty },
                borrowedStock: { increment: reqItem.requestedQty },
              },
            });

            loanItemsToCreate.push({
              itemType: 'INVENTORY',
              inventoryId: inv.id,
              currentHolderId: freshReq.employeeId,
              quantity: reqItem.requestedQty,
              status: 'DIPINJAM',
            });
          }
        }

        const adminUserId = freshReq.adminId || session.id;
        const allConsumableDone =
          loanItemsToCreate.length > 0 && loanItemsToCreate.every((it) => it.status === 'SELESAI');
        const loanTx = await tx.loanTransaction.create({
          data: {
            transactionNumber,
            employeeId: freshReq.employeeId,
            adminId: adminUserId,
            expectedReturnDate: freshReq.expectedReturnDate,
            actualReturnDate: allConsumableDone ? new Date() : null,
            purpose: freshReq.purpose || 'Peminjaman Request Operator',
            notes: `Dikonfirmasi dari request ${freshReq.requestNumber}`,
            status: allConsumableDone ? 'SELESAI' : 'DIPINJAM',
            items: {
              create: loanItemsToCreate,
            },
          },
          include: { items: true },
        });

        const updatedReq = await tx.loanRequest.update({
          where: { id },
          data: {
            status: 'DITERIMA',
            loanTransactionId: loanTx.id,
          },
        });

        await tx.auditLog.create({
          data: {
            action: 'TERIMA_REQUEST_PINJAM',
            adminId: session.id,
            adminName: freshReq.employee.name,
            details: `Operator ${freshReq.employee.name} (${freshReq.employee.nik}) menerima fisik barang request ${freshReq.requestNumber} -> Transaksi aktif ${transactionNumber}.`,
          },
        });

        return { updatedReq, loanTx };
      });

      return NextResponse.json({ success: true, data: result.updatedReq, loan: result.loanTx });
    }

    // 4. OPERATOR_REJECT / CANCEL: Operator menolak barang yang disiapkan atau membatalkan request
    if (action === 'OPERATOR_REJECT' || action === 'CANCEL') {
      if (session.role === 'OPERATOR' && existingReq.employeeId !== session.employeeId) {
        return NextResponse.json({ error: 'Akses ditolak.' }, { status: 403 });
      }
      if (!['MENUNGGU_ADMIN', 'SIAP_DIAMBIL'].includes(existingReq.status)) {
        return NextResponse.json({ error: 'Request ini sudah selesai diproses.' }, { status: 400 });
      }

      const updated = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${id}))`;

        const freshReq = await tx.loanRequest.findUnique({
          where: { id },
          include: { employee: true, items: true },
        });
        if (!freshReq || !['MENUNGGU_ADMIN', 'SIAP_DIAMBIL'].includes(freshReq.status)) {
          throw new Error('Request ini sudah selesai diproses.');
        }

        const nextStatus = action === 'CANCEL' ? 'DIBATALKAN' : 'DITOLAK';
        const claimed = await tx.loanRequest.updateMany({
          where: { id, status: { in: ['MENUNGGU_ADMIN', 'SIAP_DIAMBIL'] } },
          data: {
            status: nextStatus,
            rejectionReason:
              rejectionReason?.trim() ||
              (action === 'CANCEL'
                ? 'Dibatalkan oleh Operator'
                : 'Ditolak oleh Operator saat pengecekan fisik'),
          },
        });
        if (claimed.count !== 1) {
          throw new Error('Request ini sudah selesai diproses.');
        }

        for (const reqItem of freshReq.items) {
          if (reqItem.assignedUnitIds) {
            try {
              const ids = JSON.parse(reqItem.assignedUnitIds) as string[];
              if (Array.isArray(ids) && ids.length > 0) {
                await tx.toolUnit.updateMany({
                  where: { id: { in: ids }, status: 'DISIAPKAN' },
                  data: { status: 'TERSEDIA' },
                });
              }
            } catch {
              // ignore
            }
          }
        }

        const res = await tx.loanRequest.findUnique({ where: { id } });

        await tx.notification.create({
          data: {
            title: `Request ${nextStatus === 'DITOLAK' ? 'Ditolak Operator' : 'Dibatalkan'} (${freshReq.requestNumber})`,
            message: `${freshReq.employee.name} ${nextStatus === 'DITOLAK' ? 'menolak penerimaan barang' : 'membatalkan pengajuan'}. Unit barcode otomatis dikembalikan ke status TERSEDIA.`,
            type: 'WARNING',
            targetRole: 'ADMIN',
            link: '/requests',
          },
        });

        return res;
      });

      await dispatchPushToUsers({
        targetRoles: ['ADMIN', 'SUPER_ADMIN'],
        payload: {
          title: `Request ${action === 'CANCEL' ? 'Dibatalkan' : 'Ditolak Operator'} (${existingReq.requestNumber})`,
          body: `${existingReq.employee.name} ${action === 'CANCEL' ? 'membatalkan pengajuan' : 'menolak penerimaan fisik barang'}.`,
          url: '/requests',
          tag: `req-cancel-${existingReq.requestNumber}`,
          urgent: false,
        },
      });

      return NextResponse.json({ success: true, data: updated });
    }

    return NextResponse.json({ error: 'Aksi tidak dikenali.' }, { status: 400 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message || 'Gagal memproses request pinjam.' }, { status: 400 });
  }
}
