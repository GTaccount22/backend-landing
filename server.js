import express from "express";
import dotenv from "dotenv";
import mercadopago from "mercadopago";

dotenv.config();

const { MercadoPagoConfig, Preference, Payment } = mercadopago;

const app = express();
app.use(express.json());

// ===== CONFIG =====
const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.PUBLIC_BASE_URL || `http://localhost:${PORT}`;
const CURRENCY_ID = process.env.CURRENCY_ID || "CLP";
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || "http://127.0.0.1:5500";

// ===== CORS (para tu Live Server en :5500) =====
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", FRONTEND_ORIGIN);
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// ===== MP CLIENT =====
if (!process.env.MP_ACCESS_TOKEN) {
  console.error("Falta MP_ACCESS_TOKEN en .env");
  process.exit(1);
}

const mp = new MercadoPagoConfig({
  accessToken: process.env.MP_ACCESS_TOKEN,
});

// ===== Health =====
app.get("/health", (_req, res) => res.json({ ok: true }));

// ===== Crear preferencia (Checkout Pro) =====
/**
 * Body esperado:
 * {
 *   "orderId": "ORDER-123",
 *   "title": "Constructor de Sistemas",
 *   "unit_price": 19990,
 *   "quantity": 1
 * }
 */
app.post("/mp/preference", async (req, res) => {
  try {
    const { orderId, title, unit_price, quantity } = req.body ?? {};

    if (!orderId) return res.status(400).json({ error: "orderId es requerido" });

    const priceNum = Number(unit_price);
    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      return res.status(400).json({ error: "unit_price debe ser numérico y > 0" });
    }

    const qtyNum = Number(quantity ?? 1);
    if (!Number.isInteger(qtyNum) || qtyNum <= 0) {
      return res.status(400).json({ error: "quantity debe ser entero y > 0" });
    }

    const pref = new Preference(mp);

    const result = await pref.create({
      body: {
        items: [
          {
            id: String(orderId),
            title: title ?? `Orden ${orderId}`,
            quantity: qtyNum,
            unit_price: priceNum,
            currency_id: CURRENCY_ID,
          },
        ],
        external_reference: String(orderId),

        back_urls: {
          success: `${BASE_URL}/pago/success`,
          pending: `${BASE_URL}/pago/pending`,
          failure: `${BASE_URL}/pago/failure`,
        },
        auto_return: "approved",

        // Webhook (en dev: requiere URL pública si quieres que MP lo llame)
        notification_url: `${BASE_URL}/mp/webhook`,
      },
    });

    return res.json({
      preference_id: result.id,
      init_point: result.init_point,
      sandbox_init_point: result.sandbox_init_point,
    });
  } catch (e) {
    console.error("Error creando preferencia:", e);
    return res.status(500).json({ error: "No se pudo crear la preferencia", details: String(e) });
  }
});

// ===== Webhook =====
// Nota: MP puede mandar query ?type=payment&data.id=123 o body {type,data:{id}}
app.post("/mp/webhook", async (req, res) => {
  // Responde rápido para que MP no reintente por timeout
  res.sendStatus(200);

  try {
    const type = req.query.type || req.body?.type;
    const paymentId = req.query["data.id"] || req.body?.data?.id;

    if (type !== "payment" || !paymentId) return;

    const payment = new Payment(mp);
    const info = await payment.get({ id: String(paymentId) });

    console.log("Webhook confirmado:", {
      paymentId: String(paymentId),
      external_reference: info.external_reference,
      status: info.status,
      status_detail: info.status_detail,
      amount: info.transaction_amount,
      currency_id: info.currency_id,
      payer_email: info.payer?.email,
    });

    // Aquí es donde en producción actualizas tu orden en DB:
    // if (info.status === "approved") marcarOrdenPagada(info.external_reference, paymentId)
  } catch (e) {
    console.error("Error en webhook:", e);
  }
});

// ===== Páginas de retorno (bonitas) =====
app.get("/pago/success", (req, res) => res.status(200).send(renderPaymentPage("success", req.query)));
app.get("/pago/pending", (req, res) => res.status(200).send(renderPaymentPage("pending", req.query)));
app.get("/pago/failure", (req, res) => res.status(200).send(renderPaymentPage("failure", req.query)));

app.listen(PORT, () => {
  console.log(`Backend MP listo: http://localhost:${PORT}`);
  console.log(`CORS permitido para: ${FRONTEND_ORIGIN}`);
});

// ===== helper =====
function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function renderPaymentPage(kind, query) {
  const map = {
    success: {
      title: "Pago aprobado",
      emoji: "✅",
      subtitle: "Listo. Tu pago fue confirmado.",
      pill: "Aprobado",
      color: "#16a34a",
      bg: "#ecfdf5",
    },
    pending: {
      title: "Pago pendiente",
      emoji: "⏳",
      subtitle: "Tu pago está en proceso. Te avisaremos cuando se confirme.",
      pill: "Pendiente",
      color: "#d97706",
      bg: "#fffbeb",
    },
    failure: {
      title: "Pago rechazado",
      emoji: "❌",
      subtitle: "No se pudo completar el pago. Puedes intentarlo de nuevo.",
      pill: "Fallido",
      color: "#dc2626",
      bg: "#fef2f2",
    },
  };

  const cfg = map[kind] ?? map.failure;

  // --- lo que SÍ es útil para el comprador ---
  const orderId = query.external_reference || "—";
  const status = query.status || query.collection_status || "—";
  const paymentId = query.payment_id || query.collection_id || "—";

  // Mostrar debug solo si viene ?debug=1
  const showDebug = String(query.debug || "") === "1";
  const rawJson = escapeHtml(JSON.stringify(query, null, 2));

  const actionsHtml = `
    <div class="actions">
      <a class="btn primary" href="${escapeHtml(FRONTEND_ORIGIN)}">Volver a la tienda</a>
      ${
        showDebug
          ? `<a class="btn" href="${escapeHtml(`${BASE_URL}/health`)}" target="_blank" rel="noopener">Ver backend</a>`
          : ``
      }
    </div>
  `;

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(cfg.title)} · Mercado Pago</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
  <style>
    :root { color-scheme: light; }
    body {
      margin: 0;
      font-family: Inter, system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif;
      background: #0b1220;
      color: #0f172a;
    }
    .wrap { min-height: 100vh; display: grid; place-items: center; padding: 28px; }
    .card {
      width: min(860px, 100%);
      background: #fff;
      border-radius: 18px;
      box-shadow: 0 20px 60px rgba(0,0,0,.35);
      overflow: hidden;
    }
    .top { padding: 22px; }
    .banner {
      display: flex; gap: 14px; align-items: center;
      padding: 18px; border-radius: 14px;
      background: ${cfg.bg};
      border: 1px solid rgba(0,0,0,.06);
    }
    .emoji {
      width: 48px; height: 48px; display: grid; place-items: center;
      border-radius: 14px; background: #fff;
      border: 1px solid rgba(0,0,0,.06);
      font-size: 22px;
    }
    .title { margin: 0; font-size: 22px; font-weight: 700; }
    .sub { margin: 6px 0 0 0; color: #334155; font-size: 14px; }
    .pill {
      margin-left: auto; padding: 8px 12px; border-radius: 999px;
      font-weight: 700; font-size: 12px; color: ${cfg.color};
      background: rgba(255,255,255,.8);
      border: 1px solid rgba(0,0,0,.06);
      white-space: nowrap;
    }

    .content { padding: 0 22px 22px 22px; }
    .grid { display: grid; grid-template-columns: 1fr; gap: 14px; }
    .box {
      border: 1px solid rgba(15,23,42,.12);
      border-radius: 14px;
      padding: 14px;
      background: #fff;
    }
    .box h3 { margin: 0 0 10px 0; font-size: 14px; }
    .kv { display: grid; gap: 10px; }
    .row {
      display:flex; justify-content:space-between; gap: 12px;
      padding: 10px 0;
      border-top: 1px solid rgba(15,23,42,.08);
    }
    .row:first-of-type { border-top: 0; padding-top: 0; }
    .k { color: #475569; font-size: 12px; }
    .v { color: #0f172a; font-weight: 700; font-size: 13px; word-break: break-word; text-align: right; }

    .actions { display:flex; gap:10px; flex-wrap:wrap; margin-top: 12px; }
    .btn {
      display:inline-flex; align-items:center; justify-content:center;
      padding: 12px 14px; border-radius: 12px;
      border: 1px solid rgba(15,23,42,.14);
      background: #fff; text-decoration:none; color:#0f172a;
      font-weight:700; font-size:13px;
    }
    .btn.primary { background:${cfg.color}; border-color:${cfg.color}; color:#fff; }

    details {
      margin-top: 14px;
      border: 1px solid rgba(15,23,42,.12);
      border-radius: 14px;
      padding: 12px 14px;
      background: #0b1220;
      color: #e2e8f0;
    }
    summary { cursor:pointer; font-weight:700; }
    pre {
      margin: 12px 0 0 0;
      padding: 12px;
      background: rgba(255,255,255,.06);
      border-radius: 12px;
      overflow: auto;
      font-size: 12px;
      line-height: 1.5;
    }

    @media (min-width: 860px) { .grid { grid-template-columns: 1fr 1fr; } }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="top">
        <div class="banner">
          <div class="emoji">${cfg.emoji}</div>
          <div>
            <h1 class="title">${escapeHtml(cfg.title)}</h1>
            <p class="sub">${escapeHtml(cfg.subtitle)}</p>
          </div>
          <div class="pill">${escapeHtml(cfg.pill)}</div>
        </div>
      </div>

      <div class="content">
        <div class="grid">
          <div class="box">
            <h3>Tu compra</h3>
            <div class="kv">
              <div class="row">
                <div class="k">Orden</div>
                <div class="v">${escapeHtml(String(orderId))}</div>
              </div>
              <div class="row">
                <div class="k">Estado</div>
                <div class="v">${escapeHtml(String(status))}</div>
              </div>
              <div class="row">
                <div class="k">Comprobante</div>
                <div class="v">${escapeHtml(String(paymentId))}</div>
              </div>
            </div>
          </div>

          <div class="box">
            <h3>Siguientes pasos</h3>
            <p style="margin:0;color:#334155;font-size:13px;line-height:1.6;">
              ${
                kind === "success"
                  ? "Te enviaremos la confirmación y el acceso por los canales que correspondan."
                  : kind === "pending"
                  ? "Espera un momento. Si sigue pendiente, intenta más tarde o usa otro medio de pago."
                  : "Intenta nuevamente o usa otro medio de pago."
              }
            </p>

            ${actionsHtml}
          </div>
        </div>

        ${
          showDebug
            ? `<details>
                <summary>Ver detalles técnicos (debug)</summary>
                <pre>${rawJson}</pre>
              </details>`
            : ""
        }
      </div>
    </div>
  </div>
</body>
</html>`;
}