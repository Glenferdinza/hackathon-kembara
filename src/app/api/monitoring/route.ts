import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { getMaxHandoversPerItem } from '@/lib/system-limits';

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.id) {
      return NextResponse.json({ error: 'Akses ditolak. Sesi autentikasi tidak valid.' }, { status: 401 });
    }
    if (session.role === 'OPERATOR') {
      return NextResponse.json(
        { error: 'Akses ditolak. Endpoint monitoring khusus Toolman / Admin Tool Room.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(request.url);
    const filter = searchParams.get('filter') || 'ALL'; // ALL, OVERDUE, DUE_SOON
    const search = searchParams.get('search') || '';

    const now = new Date();
    const maxHandovers = getMaxHandoversPerItem();

    const loans = await prisma.loanTransaction.findMany({
      where: {
        status: { not: 'SELESAI' },
      },
      select: {
        id: true,
        transactionNumber: true,
        loanDate: true,
        expectedReturnDate: true,
        purpose: true,
        notes: true,
        employee: {
          select: {
            id: true,
            nik: true,
            employeeCode: true,
            name: true,
            department: true,
            shift: true,
            phone: true,
            email: true,
          },
        },
        items: {
          select: {
            id: true,
            itemType: true,
            quantity: true,
            returnedQuantity: true,
            status: true,
            tool: { select: { id: true, code: true, name: true } },
            toolUnit: { select: { id: true, unitCode: true, notes: true, remainingLifeMinutes: true } },
            currentHolder: {
              select: {
                id: true,
                nik: true,
                employeeCode: true,
                name: true,
                department: true,
                shift: true,
                phone: true,
                email: true,
              },
            },
            inventory: { select: { id: true, code: true, name: true } },
            handovers: {
              where: { status: { in: ['ACCEPTED', 'PENDING'] } },
              orderBy: { createdAt: 'asc' },
              select: {
                id: true,
                handoverNumber: true,
                status: true,
                createdAt: true,
                respondedAt: true,
                fromEmployee: { select: { name: true } },
                toEmployee: { select: { name: true } },
              },
            },
          },
        },
      },
      orderBy: { expectedReturnDate: 'asc' },
    });

    const enriched = loans.map((loan) => {
      const expTime = new Date(loan.expectedReturnDate).getTime();
      const diffMs = expTime - now.getTime();
      const diffHours = Math.round(diffMs / (1000 * 60 * 60));

      let status = 'DIPINJAM';
      let durationText = '';

      if (diffMs < 0) {
        status = 'TERLAMBAT';
        const absHours = Math.abs(diffHours);
        const days = Math.floor(absHours / 24);
        const remHours = absHours % 24;
        durationText = days > 0 ? `Terlambat ${days} hari ${remHours} jam` : `Terlambat ${absHours} jam`;
      } else if (diffHours <= 24) {
        status = 'MENDEKATI_JATUH_TEMPO';
        durationText = `Tersisa ${diffHours} jam`;
      } else {
        const days = Math.floor(diffHours / 24);
        durationText = `Tersisa ${days} hari`;
      }

      const itemsList = loan.items
        .filter((i) => i.quantity - i.returnedQuantity > 0)
        .map((i) => {
          const codeLabel = i.toolUnit
            ? `${i.toolUnit.unitCode}${i.toolUnit.notes ? ` (${i.toolUnit.notes})` : ''}`
            : i.tool
            ? i.tool.code
            : i.inventory?.code;
          const itemName = i.tool ? i.tool.name : i.inventory?.name;
          const unreturned = i.quantity - i.returnedQuantity;
          return `${codeLabel} - ${itemName} (${unreturned} unit)`;
        })
        .join(', ');

      // Jika item sudah dialihkan ke Shift 2 / orang terakhir, tagih ke pemegang terakhir
      const activeShiftedItem = loan.items.find(
        (i) => i.status === 'DIPINJAM' && i.currentHolder && i.currentHolder.id !== loan.employee.id
      );
      const targetPerson = activeShiftedItem?.currentHolder || loan.employee;

      // WhatsApp reminder link & template
      let waLink = null;
      let emailLink = null;

      if (targetPerson.phone) {
        let phone = targetPerson.phone.replace(/[^0-9]/g, '');
        if (phone.startsWith('0')) {
          phone = '62' + phone.slice(1);
        }
        const message = `Halo Sdr/i ${targetPerson.name} (${targetPerson.department}),\n\nMengingatkan perihal peminjaman perkakas di Tool Room PT YPTI dengan No. Transaksi *${loan.transactionNumber}*:\nBarang: ${itemsList}\nTenggat Pengembalian: ${new Date(loan.expectedReturnDate).toLocaleString('id-ID')}\nStatus: *${status === 'TERLAMBAT' ? 'SUDAH MELEWATI TENGGAT' : 'JATUH TEMPO HARI INI'}*.\n\nMohon untuk segera mengembalikan unit tersebut ke ruang Tool Room / Gudang Pusat untuk verifikasi kondisi barang.\n\nTerima kasih.\n*Toolman Tool Room PT YPTI*`;
        waLink = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
      }

      if (targetPerson.email) {
        const subject = `[PENGINGAT TOOL ROOM PT YPTI] Pengembalian ${loan.transactionNumber}`;
        const body = `Halo ${targetPerson.name},\n\nMengingatkan perihal peminjaman alat:\nNo. Transaksi: ${loan.transactionNumber}\nBarang: ${itemsList}\nTenggat Pengembalian: ${new Date(loan.expectedReturnDate).toLocaleString('id-ID')}\n\nMohon segera dikembalikan ke Tool Room PT YPTI.\n\nSalam,\nToolman Tool Room`;
        emailLink = `mailto:${targetPerson.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      }

      return {
        id: loan.id,
        transactionNumber: loan.transactionNumber,
        employee: loan.employee,
        currentHolder: targetPerson,
        hasHandoverHolder: Boolean(activeShiftedItem && targetPerson.id !== loan.employee.id),
        loanDate: loan.loanDate,
        expectedReturnDate: loan.expectedReturnDate,
        purpose: loan.purpose,
        notes: loan.notes,
        status,
        diffHours,
        durationText,
        items: loan.items.map((i) => ({
          ...i,
          handoverCount: i.handovers.filter((h) => h.status === 'ACCEPTED').length,
        })),
        itemsList,
        maxHandovers,
        waLink,
        emailLink,
      };
    });

    let filtered = enriched;
    if (filter === 'OVERDUE') {
      filtered = enriched.filter((l) => l.status === 'TERLAMBAT');
    } else if (filter === 'DUE_SOON') {
      filtered = enriched.filter((l) => l.status === 'MENDEKATI_JATUH_TEMPO');
    }

    if (search) {
      const q = search.toLowerCase();
      filtered = filtered.filter(
        (l) =>
          l.transactionNumber.toLowerCase().includes(q) ||
          l.employee.name.toLowerCase().includes(q) ||
          l.employee.nik.toLowerCase().includes(q) ||
          Boolean(l.employee.employeeCode && l.employee.employeeCode.toLowerCase().includes(q)) ||
          l.employee.department.toLowerCase().includes(q) ||
          l.currentHolder.name.toLowerCase().includes(q) ||
          l.currentHolder.nik.toLowerCase().includes(q) ||
          Boolean(
            l.currentHolder.employeeCode &&
              l.currentHolder.employeeCode.toLowerCase().includes(q)
          )
      );
    }

    return NextResponse.json({
      data: filtered,
      counts: {
        total: enriched.length,
        overdue: enriched.filter((l) => l.status === 'TERLAMBAT').length,
        dueSoon: enriched.filter((l) => l.status === 'MENDEKATI_JATUH_TEMPO').length,
      },
    });
  } catch (err) {
    return NextResponse.json({ error: 'Gagal memuat monitoring keterlambatan: ' + String(err) }, { status: 500 });
  }
}
