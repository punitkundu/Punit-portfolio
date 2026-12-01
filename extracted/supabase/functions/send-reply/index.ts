import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { Resend } from "https://esm.sh/resend@2.0.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const resend = new Resend(Deno.env.get("RESEND_API_KEY") ?? "");

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  try {
    if (!Deno.env.get("RESEND_API_KEY")) {
      return json({ error: "Email service is not configured" }, 503);
    }

    const { to, subject, text } = await req.json();
    if (
      typeof to !== "string" ||
      typeof subject !== "string" ||
      typeof text !== "string"
    ) {
      return json({ error: "Missing fields" }, 400);
    }

    const cleanTo = to.trim();
    const cleanSubject = subject.trim();
    const cleanText = text.trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanTo)) {
      return json({ error: "Invalid recipient email" }, 400);
    }
    if (!cleanSubject || cleanSubject.length > 200) {
      return json({ error: "Subject is required and must be under 200 characters" }, 400);
    }
    if (!cleanText || cleanText.length > 10000) {
      return json({ error: "Reply is required and must be under 10,000 characters" }, 400);
    }

    const from = Deno.env.get("RESEND_FROM") ?? "Punit Kundu <onboarding@resend.dev>";
    const { data, error } = await resend.emails.send({
      from,
      to: [cleanTo],
      subject: cleanSubject,
      text: cleanText,
    });

    if (error) throw error;
    return json({ success: true, data });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Email send failed";
    return json({ error: message }, 500);
  }
});
