// THE DRINKS HOUSE — Telegram-бот на Cloudflare Workers.
// Нужно в Settings → Variables and Secrets:
//   BOT_TOKEN  (Secret) — токен бота от BotFather
//   SECRET     (Secret) — любое длинное слово
//   ADMIN_CODE (Secret) — код, которым владелец назначает себя получателем заказов (/admin КОД)
// И в Settings → Bindings: KV namespace с именем переменной DB.
// После Deploy один раз открыть: https://АДРЕС-ВОРКЕРА/setup?key=SECRET

const SHOP = "https://sulv4834-droid.github.io/drinkshouse/";

const WELCOME = `<b>THE DRINKS HOUSE</b>
<i>Частный погреб с доставкой по Дубаю</i>

Добро пожаловать.

Шампанское Krug и Dom Pérignon, коньяки Hennessy, редкие виски и вина от домов, хранящих традиции более двух веков.

Мы бережно доставим ваш выбор к ужину, празднику или в подарок, в удобное для вас время.

Нажмите «Открыть магазин», чтобы выбрать напитки.

<i>Только для гостей старше 21 года.</i>`;

const DELIVERY = `<b>Доставка и оплата</b>

• Доставляем по всему Дубаю.
• Оплата наличными или картой курьеру при получении.
• Цены в дирхамах (AED).
• Курьер проверяет документ: продажа только с 21 года.

Время и стоимость доставки менеджер уточнит после заказа.`;

const CONTACT = `<b>Связь с нами</b>

Напишите вопрос прямо в этот чат — менеджер ответит здесь же.`;

const B = { shop: "🛍 Открыть магазин", orders: "🧾 Мои заказы", delivery: "🚚 Доставка и оплата", contact: "💬 Связаться с нами" };
const STATUS = { new: "🕐 Новый", ok: "✅ Принят", way: "🚚 В пути", done: "📦 Доставлен", cancel: "❌ Отменён" };

const shopUrl = (origin) => SHOP + "?api=" + encodeURIComponent(origin);
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const money = (n) => Number(n).toLocaleString("ru-RU") + " AED";

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return r.json();
}

function keyboard(origin) {
  return {
    resize_keyboard: true, is_persistent: true,
    keyboard: [
      [{ text: B.shop, web_app: { url: shopUrl(origin) } }],
      [{ text: B.orders }, { text: B.delivery }],
      [{ text: B.contact }],
    ],
  };
}

// Проверка подписи данных Mini App (initData), чтобы заказ точно пришёл из Telegram.
async function hmac(key, msg) {
  const k = await crypto.subtle.importKey("raw", typeof key === "string" ? new TextEncoder().encode(key) : key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
}
async function checkInitData(initData, token) {
  const p = new URLSearchParams(initData);
  const hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const dcs = [...p.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("\n");
  const secret = await hmac("WebAppData", token);
  const sig = [...(await hmac(secret, dcs))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (sig !== hash) return null;
  const age = Date.now() / 1000 - Number(p.get("auth_date") || 0);
  if (age > 86400) return null;
  return JSON.parse(p.get("user") || "null");
}

function orderText(o, forAdmin) {
  const lines = o.items.map((i) => `• ${esc(i.name)} × ${i.qty} = ${money(i.price * i.qty)}`).join("\n");
  let t = `<b>Заказ №${o.id}</b> · ${STATUS[o.status]}\n\n${lines}\n\n<b>Итого: ${money(o.total)}</b>`;
  if (forAdmin) {
    t += `\n\n👤 ${esc(o.name)}${o.username ? " (@" + esc(o.username) + ")" : ""}\n📞 ${esc(o.phone)}\n📍 ${esc(o.address)}\n💳 ${esc(o.pay)}`;
    if (o.note) t += `\n📝 ${esc(o.note)}`;
  } else {
    t += `\n\n📍 ${esc(o.address)}\n💳 ${esc(o.pay)}`;
  }
  return t;
}
const adminButtons = (id) => ({
  inline_keyboard: [
    [{ text: "✅ Принят", callback_data: `st:${id}:ok` }, { text: "🚚 В пути", callback_data: `st:${id}:way` }],
    [{ text: "📦 Доставлен", callback_data: `st:${id}:done` }, { text: "❌ Отменить", callback_data: `st:${id}:cancel` }],
  ],
});

const cors = { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { "content-type": "application/json", ...cors } });

async function newOrder(req, env) {
  const b = await req.json().catch(() => null);
  if (!b) return json({ ok: false, error: "bad request" }, 400);
  const user = await checkInitData(b.initData || "", env.BOT_TOKEN);
  if (!user) return json({ ok: false, error: "Откройте магазин из Telegram-бота" }, 403);
  const items = (b.items || []).filter((i) => i && i.qty > 0).slice(0, 60).map((i) => ({ name: String(i.name).slice(0, 80), qty: Math.min(99, i.qty | 0), price: Math.max(0, Number(i.price) || 0) }));
  if (!items.length) return json({ ok: false, error: "Корзина пуста" }, 400);
  for (const f of ["name", "phone", "address"]) if (!String(b[f] || "").trim()) return json({ ok: false, error: "Заполните все поля" }, 400);
  const id = Number((await env.DB.get("seq")) || 1000) + 1;
  await env.DB.put("seq", String(id));
  const o = {
    id, status: "new", items, total: items.reduce((s, i) => s + i.price * i.qty, 0),
    name: String(b.name).slice(0, 80), phone: String(b.phone).slice(0, 40), address: String(b.address).slice(0, 300),
    pay: String(b.pay || "").slice(0, 40), note: String(b.note || "").slice(0, 500),
    user: user.id, username: user.username || "", at: Date.now(),
  };
  await env.DB.put(`order:${id}`, JSON.stringify(o));
  const mine = JSON.parse((await env.DB.get(`user:${user.id}`)) || "[]");
  mine.unshift(id);
  await env.DB.put(`user:${user.id}`, JSON.stringify(mine.slice(0, 20)));
  await tg(env, "sendMessage", { chat_id: user.id, parse_mode: "HTML", text: `Спасибо! Ваш заказ принят.\n\n${orderText(o, false)}\n\nМенеджер скоро свяжется с вами для подтверждения.` });
  const admin = await env.DB.get("admin");
  if (admin) await tg(env, "sendMessage", { chat_id: admin, parse_mode: "HTML", text: "🔔 Новый заказ\n\n" + orderText(o, true), reply_markup: adminButtons(id) });
  return json({ ok: true, id });
}

async function onUpdate(u, env, origin) {
  if (u.callback_query) {
    const q = u.callback_query;
    const admin = await env.DB.get("admin");
    const [k, id, st] = (q.data || "").split(":");
    if (k !== "st" || String(q.from.id) !== admin || !STATUS[st]) return tg(env, "answerCallbackQuery", { callback_query_id: q.id });
    const o = JSON.parse((await env.DB.get(`order:${id}`)) || "null");
    if (!o) return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: "Заказ не найден" });
    o.status = st;
    await env.DB.put(`order:${id}`, JSON.stringify(o));
    await tg(env, "editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, parse_mode: "HTML", text: "🔔 Заказ\n\n" + orderText(o, true), reply_markup: st === "done" || st === "cancel" ? undefined : adminButtons(id) });
    await tg(env, "sendMessage", { chat_id: o.user, parse_mode: "HTML", text: `Статус заказа №${o.id}: <b>${STATUS[st]}</b>` });
    return tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: STATUS[st] });
  }

  const m = u.message;
  if (!m || m.chat.type !== "private") return;
  const chat = m.chat.id, text = (m.text || "").trim();
  const admin = await env.DB.get("admin");

  if (text.startsWith("/start")) {
    await tg(env, "setChatMenuButton", { chat_id: chat, menu_button: { type: "web_app", text: "Магазин", web_app: { url: shopUrl(origin) } } });
    await tg(env, "sendMessage", { chat_id: chat, text: WELCOME, parse_mode: "HTML", reply_markup: { inline_keyboard: [[{ text: B.shop, web_app: { url: shopUrl(origin) } }]] } });
    return tg(env, "sendMessage", { chat_id: chat, text: "Меню всегда под рукой 👇", reply_markup: keyboard(origin) });
  }
  if (text.startsWith("/admin")) {
    if (env.ADMIN_CODE && text.split(/\s+/)[1] === env.ADMIN_CODE) {
      await env.DB.put("admin", String(chat));
      return tg(env, "sendMessage", { chat_id: chat, text: "Готово. Новые заказы и сообщения клиентов будут приходить сюда.\n\nЧтобы ответить клиенту, ответьте (Reply) на его сообщение." });
    }
    return tg(env, "sendMessage", { chat_id: chat, text: "Неверный код." });
  }
  if (text === B.orders || text === "/orders") {
    const ids = JSON.parse((await env.DB.get(`user:${chat}`)) || "[]").slice(0, 5);
    if (!ids.length) return tg(env, "sendMessage", { chat_id: chat, text: "У вас пока нет заказов. Нажмите «Открыть магазин», чтобы выбрать напитки.", reply_markup: keyboard(origin) });
    const list = [];
    for (const id of ids) { const o = JSON.parse((await env.DB.get(`order:${id}`)) || "null"); if (o) list.push(orderText(o, false)); }
    return tg(env, "sendMessage", { chat_id: chat, parse_mode: "HTML", text: "<b>Ваши последние заказы</b>\n\n" + list.join("\n\n— — —\n\n") });
  }
  if (text === B.delivery) return tg(env, "sendMessage", { chat_id: chat, text: DELIVERY, parse_mode: "HTML" });
  if (text === B.contact) return tg(env, "sendMessage", { chat_id: chat, text: CONTACT, parse_mode: "HTML" });

  // Ответ владельца клиенту: Reply на пересланное сообщение
  if (admin && String(chat) === admin && m.reply_to_message) {
    const to = await env.DB.get(`reply:${m.reply_to_message.message_id}`);
    if (to) {
      await tg(env, "copyMessage", { chat_id: to, from_chat_id: chat, message_id: m.message_id });
      return tg(env, "sendMessage", { chat_id: chat, text: "✓ Отправлено клиенту", reply_to_message_id: m.message_id });
    }
  }
  // Сообщение клиента — владельцу
  if (admin && String(chat) !== admin) {
    const head = await tg(env, "sendMessage", { chat_id: admin, parse_mode: "HTML", text: `💬 Сообщение от ${esc(m.from.first_name || "")}${m.from.username ? " (@" + esc(m.from.username) + ")" : ""}` });
    const c = await tg(env, "copyMessage", { chat_id: admin, from_chat_id: chat, message_id: m.message_id });
    if (c.ok) await env.DB.put(`reply:${c.result.message_id}`, String(chat), { expirationTtl: 60 * 60 * 24 * 30 });
    if (head.ok) await env.DB.put(`reply:${head.result.message_id}`, String(chat), { expirationTtl: 60 * 60 * 24 * 30 });
    return tg(env, "sendMessage", { chat_id: chat, text: "Спасибо! Менеджер ответит вам здесь в ближайшее время." });
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    if (url.pathname === "/order" && req.method === "POST") return newOrder(req, env);
    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.SECRET) return new Response("Неверный key", { status: 403 });
      const r = await tg(env, "setWebhook", { url: url.origin + "/hook", secret_token: env.SECRET, allowed_updates: ["message", "callback_query"] });
      await tg(env, "setChatMenuButton", { menu_button: { type: "web_app", text: "Магазин", web_app: { url: shopUrl(url.origin) } } });
      return new Response(r.ok ? "Готово! Бот подключён. Откройте его в Telegram и нажмите «Старт»." : "Ошибка: " + JSON.stringify(r), { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    if (url.pathname === "/hook" && req.method === "POST") {
      if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.SECRET) return new Response("forbidden", { status: 403 });
      await onUpdate(await req.json(), env, url.origin);
      return new Response("ok");
    }
    return new Response("THE DRINKS HOUSE bot");
  },
};
