import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createUserSchema } from "@/lib/validators/auth";
import { toTenantContext } from "@/services/tenant-context";
import { createUser, listUsers } from "@/services/user.service";

export async function GET() {
  try {
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);
    const users = await listUsers(ctx);
    return NextResponse.json({ users }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);
    const input = await parseJsonBody(request, createUserSchema);
    const user = await createUser(ctx, input);
    return NextResponse.json({ user }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}