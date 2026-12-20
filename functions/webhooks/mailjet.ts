import { handleMailjetWebhookRequestD1, type PagesEnv } from '../_compliance';

export async function onRequestGet(): Promise<Response> {
  return new Response(JSON.stringify({ ok: true, provider: 'mailjet' }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequestPost(context: {
  request: Request;
  env: PagesEnv;
}): Promise<Response> {
  return handleMailjetWebhookRequestD1(context.request, context.env);
}
