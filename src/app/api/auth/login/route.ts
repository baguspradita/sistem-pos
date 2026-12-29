import { NextResponse, type NextRequest } from "next/server";
import { createSessionCookie } from "@/lib/auth/session";
import {
  extractClientIp,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { loginSchema } from "@/lib/validators/auth";
import { authenticateUser } from "@/services/auth.service";

export async function POST(request: NextRequest) {
  try {
    const input = await parseJsonBody(request, loginSchema);
    const clientIp = extractClientIp(request);
    const result = await authenticateUser(input, clientIp, {
      ipAddress: clientIp,
      userAgent: request.headers.get("user-agent"),
    });

    await createSessionCookie({
      userId: result.user.id,
      tenantId: result.tenant.id,
      role: result.user.role,
    });

    return NextResponse.json(
      {
        user: result.user,
        tenant: result.tenant,
      },
      { status: 200 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}