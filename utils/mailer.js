/**
 * Módulo de envío de correos transaccionales usando la API HTTPS de Brevo.
 * No requiere librerías SMTP externas y funciona sobre puerto 443 (compatible con Render.com).
 *
 * Variables de entorno requeridas:
 * - BREVO_API_KEY      : Clave API generada en Brevo (SMTP & API -> API Keys)
 * - BREVO_SENDER_EMAIL : Correo remitente verificado en Brevo
 * - BREVO_SENDER_NAME  : (Opcional) Nombre visible del remitente (default: 'Billetera.JS')
 */

const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      case "'": return '&#39;';
      default: return ch;
    }
  });
}

function estaBrevoConfigurado() {
  return Boolean(
    process.env.BREVO_API_KEY &&
    process.env.BREVO_API_KEY.trim() &&
    process.env.BREVO_SENDER_EMAIL &&
    process.env.BREVO_SENDER_EMAIL.trim()
  );
}

function construirHtmlRecuperacion(nombre, codigo) {
  const nombreSeguro = escapeHtml(nombre || 'Usuario');
  const codigoSeguro = escapeHtml(codigo);

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:24px;background-color:#0f172a;font-family:Inter,Arial,Helvetica,sans-serif;color:#f8fafc;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background-color:#1e293b;border:1px solid #334155;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:28px 28px 16px;text-align:center;">
        <h1 style="margin:0;font-size:22px;font-weight:800;color:#e879f9;">Billetera.JS</h1>
        <p style="margin:6px 0 0;font-size:13px;color:#94a3b8;">Recuperación de Contraseña</p>
      </td>
    </tr>
    <tr>
      <td style="padding:8px 28px 24px;">
        <p style="margin:0 0 14px;font-size:15px;line-height:1.5;color:#e2e8f0;">
          Hola <strong>${nombreSeguro}</strong>,
        </p>
        <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#cbd5e1;">
          Recibimos una solicitud para restablecer la contraseña de tu cuenta. Ingresa el siguiente código de 6 dígitos en la pantalla de recuperación:
        </p>
        <div style="text-align:center;margin:22px 0;">
          <span style="display:inline-block;padding:14px 28px;background-color:#0f172a;border:1px solid #d946ef;border-radius:12px;font-size:30px;font-weight:800;letter-spacing:10px;color:#ffffff;font-family:'Courier New',Courier,monospace;">
            ${codigoSeguro}
          </span>
        </div>
        <p style="margin:0 0 10px;font-size:13px;line-height:1.5;color:#94a3b8;text-align:center;">
          Este código es de un solo uso y expira en <strong>15 minutos</strong>.
        </p>
        <p style="margin:18px 0 0;padding-top:14px;border-top:1px solid #334155;font-size:12px;line-height:1.5;color:#94a3b8;">
          Si tú no solicitaste este cambio, puedes ignorar este correo con tranquilidad: tu contraseña actual no ha sido modificada.
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Envía el código OTP de 6 dígitos mediante Brevo API v3.
 * En entorno local sin variables de Brevo configuradas, permite pruebas imprimiendo
 * el código únicamente en la consola del servidor.
 */
async function enviarCodigoRecuperacion({ toEmail, toName, codigo }) {
  if (!estaBrevoConfigurado()) {
    if (process.env.RENDER) {
      throw new Error('El servicio de correo (Brevo) no está configurado en el servidor.');
    }
    console.warn('⚠️ [Mailer Local] BREVO_API_KEY o BREVO_SENDER_EMAIL no configurados en .env.');
    console.log(`📩 [DEV - Código de recuperación para ${toEmail}]: ${codigo} (expira en 15 min)`);
    return { mode: 'dev-console' };
  }

  const senderEmail = process.env.BREVO_SENDER_EMAIL.trim();
  const senderName  = (process.env.BREVO_SENDER_NAME || 'Billetera.JS').trim();

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 12000);

  try {
    const response = await fetch(BREVO_ENDPOINT, {
      method: 'POST',
      headers: {
        'accept': 'application/json',
        'content-type': 'application/json',
        'api-key': process.env.BREVO_API_KEY.trim()
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: toEmail, name: toName || toEmail }],
        subject: 'Código de recuperación de contraseña — Billetera.JS',
        htmlContent: construirHtmlRecuperacion(toName, codigo),
        textContent: `Hola ${toName || 'Usuario'}, tu código de recuperación de Billetera.JS es: ${codigo}. Expira en 15 minutos. Si no solicitaste este cambio, ignora este mensaje.`
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`Brevo respondió HTTP ${response.status}: ${errorText.slice(0, 200)}`);
    }

    return { mode: 'brevo' };
  } finally {
    clearTimeout(timeoutId);
  }
}

module.exports = {
  estaBrevoConfigurado,
  enviarCodigoRecuperacion
};
