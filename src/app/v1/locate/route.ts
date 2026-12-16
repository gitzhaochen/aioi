import {
  handleLocateMethodNotAllowedRequest,
  handleLocateOptionsRequest,
  handleLocateRequest,
} from '@/lib/server/handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  return handleLocateRequest(request);
}

export async function OPTIONS(request: Request): Promise<Response> {
  return handleLocateOptionsRequest(request);
}

export async function GET(request: Request): Promise<Response> {
  return handleLocateMethodNotAllowedRequest(request);
}
