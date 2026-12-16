import {
  handleAddressSuggestionsMethodNotAllowedRequest,
  handleAddressSuggestionsOptionsRequest,
  handleAddressSuggestionsRequest,
} from '@/lib/server/handlers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<Response> {
  return handleAddressSuggestionsRequest(request);
}

export async function OPTIONS(request: Request): Promise<Response> {
  return handleAddressSuggestionsOptionsRequest(request);
}

export async function GET(request: Request): Promise<Response> {
  return handleAddressSuggestionsMethodNotAllowedRequest(request);
}
