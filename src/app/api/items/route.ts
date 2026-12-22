import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createItemSchema } from "@/lib/validators/catalog";
import { createItem, listItems } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

const categoryIdQuerySchema = z.uuid("ID kategori tidak valid");

function parseBooleanQueryParam(
  rawValue: string | null,
  paramName: string,
): boolean {
  if (rawValue === null || rawValue === "") {
    return false;
  }
  if (rawValue === "true") {
    return true;
  }
  if (rawValue === "false") {
    return false;
  }
  throw new ValidationError(
    `Parameter ${paramName} harus bernilai "true" atau "false".`,
  );
}

export async function GET(request: NextRequest) {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);

    const searchParams = request.nextUrl.searchParams;
    const rawSearch = searchParams.get("search") ?? undefined;
    const rawCategoryId = searchParams.get("categoryId");

    let categoryId: string | undefined;
    if (rawCategoryId !== null && rawCategoryId.trim() !== "") {
      const parsedCategory = categoryIdQuerySchema.safeParse(rawCategoryId);
      if (!parsedCategory.success) {
        throw new ValidationError("ID kategori tidak valid.");
      }
      categoryId = parsedCategory.data;
    }

    const includeInactive = parseBooleanQueryParam(
      searchParams.get("includeInactive"),
      "includeInactive",
    );
    const favoriteOnly = parseBooleanQueryParam(
      searchParams.get("favoriteOnly"),
      "favoriteOnly",
    );

    const items = await listItems(ctx, {
      search: rawSearch,
      categoryId,
      includeInactive,
      favoriteOnly,
    });

    return NextResponse.json({ items }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const input = await parseJsonBody(request, createItemSchema);
    const ctx = toTenantContext(session);
    const item = await createItem(ctx, input);
    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
