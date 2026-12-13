
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });

const BANKS = {
  "603799": "بانک ملی",
  "589210": "بانک سپه",
  "627648": "بانک توسعه صادرات",
  "627961": "بانک صنعت و معدن",
  "603770": "بانک کشاورزی",
  "628023": "بانک مسکن",
  "627760": "پست بانک",
  "502908": "بانک توسعه تعاون",
  "621986": "بانک سامان",
  "639607": "بانک سرمایه",
  "627412": "بانک اقتصاد نوین",
  "622106": "بانک پارسیان",
  "502229": "بانک پاسارگاد",
  "627488": "بانک کارآفرین",
  "639346": "بانک سینا",
  "504172": "بانک قرض‌الحسنه رسالت",
  "505809": "بانک خاورمیانه",
  "636214": "بانک آینده",
  "505416": "بانک گردشگری",
  "507677": "بانک دی",
  "585983": "بانک تجارت",
  "589463": "بانک رفاه کارگران",
  "627353": "بانک تجارت",
  "627381": "بانک انصار",
  "606373": "بانک قرض‌الحسنه مهر ایران"
};

function digitsOnly(value) {
  return String(value || "")
    .replace(/[۰-۹]/g, d => "۰۱۲۳۴۵۶۷۸۹".indexOf(d))
    .replace(/[٠-٩]/g, d => "٠١٢٣٤٥٦٧٨٩".indexOf(d))
    .replace(/\D/g, "");
}

function luhnValid(number) {
  let sum = 0;
  let doubleDigit = false;

  for (let i = number.length - 1; i >= 0; i--) {
    let n = Number(number[i]);

    if (doubleDigit) {
      n *= 2;
      if (n > 9) n -= 9;
    }

    sum += n;
    doubleDigit = !doubleDigit;
  }

  return sum % 10 === 0;
}

function ibanValid(value) {
  const iban = String(value || "").replace(/\s+/g, "").toUpperCase();

  if (!/^IR\d{24}$/.test(iban)) return false;

  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;

  for (const ch of rearranged) {
    const part = /[A-Z]/.test(ch)
      ? String(ch.charCodeAt(0) - 55)
      : ch;

    for (const digit of part) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }

  return remainder === 1;
}

function mask(value) {
  return value.slice(0, 4) + "…" + value.slice(-4);
}

async function telegram(env, method, payload) {
  const response = await fetch(
    `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    }
  );

  if (!response.ok) throw new Error("Telegram API error");
  return response.json();
}

async function sendMessage(env, chatId, text) {
  return telegram(env, "sendMessage", {
    chat_id: chatId,
    text
  });
}

async function consumeFreeCheck(env, userId, kind, masked, result) {
  const user = await env.DB.prepare(
    "SELECT free_used FROM users WHERE telegram_id = ?"
  ).bind(String(userId)).first();

  if (user && user.free_used >= 1) return false;

  await env.DB.prepare(
    `INSERT INTO users (telegram_id, free_used)
     VALUES (?, 1)
     ON CONFLICT(telegram_id)
     DO UPDATE SET free_used = 1`
  ).bind(String(userId)).run();

  await env.DB.prepare(
    `INSERT INTO checks
     (telegram_id, kind, input_masked, result_json)
     VALUES (?, ?, ?, ?)`
  ).bind(
    String(userId),
    kind,
    masked,
    JSON.stringify(result)
  ).run();

  return true;
}

async function handleText(env, message) {
  const chatId = message.chat.id;
  const userId = message.from.id;
  const text = String(message.text || "").trim();
  const command = text.toLowerCase();

  if (command === "/start" || command === "/help") {
    return sendMessage(env, chatId,
      "به BANK INTELLIGENCE خوش آمدید.\n\n" +
      "دستورهای ربات:\n" +
      "/card شماره کارت\n" +
      "/iban شماره شبا\n\n" +
      "هر کاربر یک بررسی رایگان دارد.\n\n" +
      "این نسخه فقط اعتبار ساختاری را بررسی می‌کند و اطلاعات هویتی اشخاص را استخراج نمی‌کند."
    );
  }

  let kind;
  let value;

  if (command.startsWith("/card")) {
    kind = "card";
    value = digitsOnly(text.slice(5));
  } else if (command.startsWith("/iban")) {
    kind = "iban";
    value = text.slice(5).replace(/\s+/g, "").toUpperCase();
  } else {
    return sendMessage(env, chatId, "برای راهنما دستور /help را ارسال کنید.");
  }

  if (!value) {
    return sendMessage(env, chatId, "لطفاً شماره موردنظر را بعد از دستور وارد کنید.");
  }

  let valid;
  let bank = "نامشخص";

  if (kind === "card") {
    if (!/^\d{16}$/.test(value)) {
      return sendMessage(env, chatId, "شماره کارت باید ۱۶ رقم باشد.");
    }

    valid = luhnValid(value);
    bank = BANKS[value.slice(0, 6)] || "از روی پیش‌شماره شناسایی نشد";
  } else {
    if (!/^IR\d{24}$/.test(value)) {
      return sendMessage(env, chatId, "شماره شبا باید با IR شروع شود و ۲۶ نویسه داشته باشد.");
    }

    valid = ibanValid(value);
  }

  const result = {
    valid,
    bank,
    note: "این بررسی تأیید مالکیت یا اطلاعات هویتی نیست."
  };

  const allowed = await consumeFreeCheck(
    env,
    userId,
    kind,
    mask(value),
    result
  );

  if (!allowed) {
    return sendMessage(env, chatId,
      "اعتبار رایگان شما قبلاً مصرف شده است. خرید اعتبار هنوز فعال نشده است."
    );
  }

  return sendMessage(env, chatId,
    "نتیجه بررسی:\n" +
    (valid ? "از نظر ساختاری معتبر است" : "از نظر ساختاری نامعتبر است") +
    "\nبانک: " + bank +
    "\n\nتوجه: این نتیجه تأیید بانکی یا اثبات مالکیت حساب نیست.\nیک اعتبار رایگان مصرف شد."
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response("BANK INTELLIGENCE is running.");
    }

    if (request.method !== "POST" || url.pathname !== "/telegram-webhook") {
      return json({ ok: false }, 404);
    }

    if (!env.BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET || !env.DB) {
      return json({ ok: false, error: "Configuration incomplete" }, 500);
    }

    const secret = request.headers.get(
      "X-Telegram-Bot-Api-Secret-Token"
    );

    if (secret !== env.TELEGRAM_WEBHOOK_SECRET) {
      return json({ ok: false }, 401);
    }

    try {
      const update = await request.json();

      if (update.message?.text) {
        await handleText(env, update.message);
      }

      return json({ ok: true });
    } catch (error) {
      console.error("Webhook error:", error);
      return json({ ok: true });
    }
  }
};
