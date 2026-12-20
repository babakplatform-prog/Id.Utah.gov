import { handleBrevoWebhookRequestD1, type PagesEnv } from '../_compliance';

export async function onRequestGet(): Promise<Response> {
  return new Response(JSON.stringify({ ok: true, provider: 'brevo' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequestPost(context: {
  request: Request;
  env: PagesEnv;
}): Promise<Response> {
  return handleBrevoWebhookRequestD1(context.request, context.env);
}
