import { handleResendWebhookRequestD1, type PagesEnv } from '../_compliance';

export async function onRequestPost(context: {
  request: Request;
  env: PagesEnv;
}): Promise<Response> {
  return handleResendWebhookRequestD1(context.request, context.env);
}
