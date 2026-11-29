import { devLoginRoute } from "@/server/auth/routes";

// 404 unless NODE_ENV !== "production" && DEV_LOGIN === "1".
export const POST = devLoginRoute;
