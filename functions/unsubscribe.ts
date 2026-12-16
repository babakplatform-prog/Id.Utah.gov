import { handleUnsubscribeRequestD1, type PagesEnv } from './_compliance';

export async function onRequest(context: {
  request: Request;
  env: PagesEnv;
}): Promise<Response> {
  return handleUnsubscribeRequestD1(context.request, context.env);
}
