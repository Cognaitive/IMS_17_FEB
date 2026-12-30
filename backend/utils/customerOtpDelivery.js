"use strict";

/**
 * Customer OTP delivery via MSG91 (SMS) and WhatsApp Cloud API.
 * Latest samay-watch disabled customer OTP login, so send stays off unless
 * CUSTOMER_OTP_SEND=on is set. Tests and local runs must never message customers.
 */

function sendingEnabled() {
  return String(process.env.CUSTOMER_OTP_SEND || "").toLowerCase() === "on";
}

function smsConfigured() {
  return Boolean(process.env.MSG91_AUTH_KEY && process.env.MSG91_OTP_TEMPLATE_ID);
}

function whatsappConfigured() {
  return Boolean(
    process.env.WHATSAPP_TOKEN &&
      process.env.WHATSAPP_PHONE_NUMBER_ID &&
      process.env.WHATSAPP_OTP_TEMPLATE
  );
}

function channelStatus() {
  return {
    enabled: sendingEnabled(),
    sms: smsConfigured(),
    whatsapp: whatsappConfigured(),
  };
}

async function sendSmsOtp(mobile, code) {
  if (!smsConfigured()) {
    const error = new Error("SMS OTP is not set up yet. An MSG91 account is required.");
    error.status = 503;
    throw error;
  }

  const url = new URL("https://control.msg91.com/api/v5/otp");
  url.searchParams.set("template_id", process.env.MSG91_OTP_TEMPLATE_ID);
  url.searchParams.set("mobile", `91${mobile}`);
  url.searchParams.set("otp", code);
  url.searchParams.set("otp_length", "6");

  const response = await fetch(url, {
    method: "POST",
    headers: {
      authkey: process.env.MSG91_AUTH_KEY,
      "Content-Type": "application/json",
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || String(body.type || "").toLowerCase() === "error") {
    const error = new Error(body.message || "Could not send SMS OTP");
    error.status = 502;
    throw error;
  }
}

async function sendWhatsappOtp(mobile, code) {
  if (!whatsappConfigured()) {
    const error = new Error("WhatsApp OTP is not set up yet. A WhatsApp Business API account is required.");
    error.status = 503;
    throw error;
  }

  const templateName = process.env.WHATSAPP_OTP_TEMPLATE;
  const language = process.env.WHATSAPP_OTP_TEMPLATE_LANG || "en";
  const response = await fetch(
    `https://graph.facebook.com/v21.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: `91${mobile}`,
        type: "template",
        template: {
          name: templateName,
          language: { code: language },
          components: [
            {
              type: "body",
              parameters: [{ type: "text", text: code }],
            },
            {
              type: "button",
              sub_type: "url",
              index: "0",
              parameters: [{ type: "text", text: code }],
            },
          ],
        },
      }),
    }
  );
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error?.message || "Could not send WhatsApp OTP");
    error.status = 502;
    throw error;
  }
}

async function sendCustomerOtp(mobile, code) {
  if (!sendingEnabled()) {
    const error = new Error("Customer OTP sending is disabled.");
    error.status = 503;
    throw error;
  }

  const status = channelStatus();
  const sent = [];
  if (status.sms) {
    await sendSmsOtp(mobile, code);
    sent.push("sms");
  }
  if (status.whatsapp) {
    await sendWhatsappOtp(mobile, code);
    sent.push("whatsapp");
  }
  if (sent.length === 0) {
    const error = new Error("OTP is not set up yet.");
    error.status = 503;
    throw error;
  }
  return sent;
}

module.exports = {
  channelStatus,
  sendCustomerOtp,
  sendingEnabled,
};
