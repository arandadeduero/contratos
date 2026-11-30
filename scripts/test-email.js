// Envía un correo de prueba por Microsoft 365 (Graph) con la misma configuración que el aviso real (para comprobar
// remitente, app de Entra ID y permisos del buzón). Con MUESTRA=true envía en su lugar la muestra del aviso con anuncios
// reales. Lee TEST_TO (destinatarios) y las variables de notify.js; no imprime direcciones ni credenciales: los logs de
// Actions son públicos.
import { createGraphClient } from '../lib/graph.js';
import { loadMailConfig, sendDigest } from '../lib/notify.js';
import { sampleDigestInputs } from '../lib/muestra.js';

try {
  const config = loadMailConfig({ ...process.env, SEND_EMAILS: '1', NOTIFY_TO: process.env.TEST_TO });
  const client = createGraphClient(config);
  if (process.env.MUESTRA === 'true') {
    // Muestra del aviso real con los últimos anuncios del dump, solo a TEST_TO y en CCO
    const inputs = await sampleDigestInputs(new URL('../dump', import.meta.url).pathname);
    await sendDigest({
      config, client, sample: true, ...inputs, onSent: (r) => console.log(`Muestra enviada (${inputs.entries.length} anuncios) a ${config.recipients.length} destinatario(s). request-id: ${r.id}`),
    });
    process.exit(0);
  }
  const result = await client.send({
    bcc: config.recipients,
    subject: '[Licitaciones] Prueba de envío',
    text: 'Correo de prueba del aviso de contratación del Ayuntamiento de Aranda de Duero. Si lo recibes, el envío funciona.',
  });
  console.log(`Enviado a ${config.recipients.length} destinatario(s) desde el remitente configurado. request-id: ${result.id}`);
} catch (error) {
  // solo el mensaje del error (código de Entra ID o Graph; no incluye tokens)
  console.error(`Fallo al enviar: ${error.message}`);
  process.exitCode = 1;
}
