import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { Resend } from "https://esm.sh/resend@2.0.0";

const resend = new Resend(Deno.env.get("RESEND_API_KEY"));

serve(async (req) => {
  try {
    const { to, subject, text } = await req.json();
    if (!to || !subject || !text) {
      return new Response(JSON.stringify({ error: "Missing fields" }), { status: 400 });
    }
    const { data, error } = await resend.emails.send({
      from: "Punit Kundu <onboarding@resend.dev>",
      to: [to],
      subject,
      text,
    });
    if (error) throw error;
    return new Response(JSON.stringify({ success: true, data }), { status: 200 });
  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }
});
