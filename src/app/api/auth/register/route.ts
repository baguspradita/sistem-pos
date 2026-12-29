import { NextResponse, type NextRequest } from "next/server";
import { RateLimitError } from "@/lib/auth/errors";
import { checkRegisterRateLimit } from "@/lib/auth/rate-limit";
import { createSessionCookie } from "@/lib/auth/session";
import {
  extractClientIp,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { registerSchema } from "@/lib/validators/auth";
import { registerOwnerAndTenant } from "@/services/auth.service";

export async function POST(request: NextRequest) {
  try {
    const input = await parseJsonBody(request, registerSchema);
    const clientIp = extractClientIp(request);
    const rateLimit = await checkRegisterRateLimit(clientIp);
    if (!rateLimit.allowed) {
      throw new RateLimitError(
        rateLimit.retryAfterSeconds ?? 3600,
        "Terlalu banyak percobaan pendaftaran. Silakan coba lagi nanti.",
      );
    }

    const result = await registerOwnerAndTenant(input, {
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
      { status: 201 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}