import { buildEmailShell, escapeHtml } from './email-layout.template';

interface MembershipReceipt {
  name: string;
  amount: number;
  method: string;
  date: string;
  reference: string;
  canReserve: boolean;
  allocations: { name: string; period: string; amount: number }[];
}

const money = (amount: number) => new Intl.NumberFormat('es-CL', {
  style: 'currency', currency: 'CLP', maximumFractionDigits: 0,
}).format(amount);

const periodLabel = (period: string) => {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return period;
  const label = new Intl.DateTimeFormat('es-CL', {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(new Date(period + '-01T00:00:00Z'));
  return label.charAt(0).toUpperCase() + label.slice(1);
};

export const buildMembershipReceiptEmail = (receipt: MembershipReceipt) => buildEmailShell({
  title: 'Comprobante de pago',
  eyebrow: 'Mensualidades · Pago confirmado',
  accent: '#86efac',
  content: `
    <p style="margin:0;color:#e2e8f0;font-size:16px;">¡Hola, ${escapeHtml(receipt.name)}!</p>
    <p style="color:#cbd5e1;line-height:1.6;">Hemos registrado correctamente el pago de tus mensualidades.</p>
    <div style="margin:20px 0;padding:24px 12px;text-align:center;background:#102441;border:1px solid #263a55;border-radius:14px;">
      <div style="color:#94a3b8;font-size:12px;letter-spacing:1px;">MONTO PAGADO</div>
      <div style="margin:8px 0;color:#f4e85a;font-size:32px;font-weight:800;">${money(receipt.amount)}</div>
      <strong style="color:#86efac;">Pago confirmado</strong>
    </div>
    <table role="presentation" width="100%" cellpadding="8" cellspacing="0" style="color:#cbd5e1;font-size:14px;">
      <tr><td>Medio de pago</td><td align="right" style="color:#f8fafc;font-weight:bold;">${escapeHtml(receipt.method)}</td></tr>
      <tr><td>Fecha de pago</td><td align="right" style="color:#f8fafc;font-weight:bold;">${escapeHtml(receipt.date || 'No disponible')}</td></tr>
    </table>
    <h2 style="margin:24px 0 12px;color:#f8fafc;font-size:17px;">Detalle de mensualidades</h2>
    <table width="100%" cellpadding="12" cellspacing="0" style="background:#102441;border:1px solid #263a55;border-radius:12px;color:#f8fafc;font-size:14px;">
      ${receipt.allocations.map(row => `<tr><td style="border-bottom:1px solid #263a55;"><strong>${escapeHtml(row.name)}</strong><br><span style="color:#94a3b8;">${escapeHtml(periodLabel(row.period))}</span></td><td align="right" style="border-bottom:1px solid #263a55;white-space:nowrap;">${money(row.amount)}</td></tr>`).join('')}
    </table>
    ${receipt.canReserve ? '<div style="margin:20px 0;padding:16px;background:#173629;border:1px solid #286044;border-radius:12px;color:#bbf7d0;"><strong style="color:#86efac;">Reservas habilitadas</strong><br>Tu cuenta se encuentra habilitada para reservar canchas.</div>' : ''}
    <div style="margin:24px 0;text-align:center;"><a href="https://ctq.serviciosasm.cl/monthlypayments" style="display:inline-block;padding:14px 24px;background:#f4e85a;color:#08172c;border-radius:10px;font-weight:bold;text-decoration:none;">Ver mis mensualidades</a></div>
    <p style="text-align:center;color:#cbd5e1;">¡Nos vemos en la cancha! 🎾</p>
    <div style="border-top:1px solid #263a55;padding-top:14px;color:#94a3b8;font-size:11px;overflow-wrap:anywhere;word-break:break-all;">Referencia del comprobante<br>${escapeHtml(receipt.reference)}</div>`,
});
