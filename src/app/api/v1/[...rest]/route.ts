import { unknownApiRoute } from "@/server/admin";

// Any /api/v1 address no route serves, for every method: the same JSON 404 a
// non-admin gets from the admin API, so that prefix cannot be told apart (spec 4.4).
export const GET = unknownApiRoute;
export const HEAD = unknownApiRoute;
export const POST = unknownApiRoute;
export const PUT = unknownApiRoute;
export const PATCH = unknownApiRoute;
export const DELETE = unknownApiRoute;
export const OPTIONS = unknownApiRoute;
