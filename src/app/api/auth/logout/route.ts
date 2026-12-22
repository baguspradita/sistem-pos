import { NextResponse, type NextRequest } from "next/server";
import { revokeCurrentSession } from "@/lib/auth/session";
import {
  assertSameOriginRequest,
  handleApiError,
} from "@/lib/http/api-response";

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    await revokeCurrentSession();
    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}