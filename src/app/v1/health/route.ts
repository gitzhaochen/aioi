import {
  handleHealthMethodNotAllowedRequest,
  handleHealthOptionsRequest,
  handleHealthRequest,
} from '@/lib/server/handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  return handleHealthRequest(request);
}

export async function OPTIONS(request: Request): Promise<Response> {
  return handleHealthOptionsRequest(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleHealthMethodNotAllowedRequest(request);
}
