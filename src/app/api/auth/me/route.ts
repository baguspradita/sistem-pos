import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/http/api-response";

export async function GET() {
  try {
    const session = await requireAuth();
    return NextResponse.json(
      {
        user: {
          id: session.userId,
          tenantId: session.tenantId,
          name: session.name,
          email: session.email,
          role: session.role,
        },
        tenant: {
          id: session.tenantId,
          name: session.tenantName,
          timezone: session.timezone,
        },
      },
      { status: 200 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}