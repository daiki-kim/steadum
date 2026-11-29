import { sessionAuth } from "@/server/auth";
import { contributionRoutes } from "@/server/aggregates/contributions";

export const { GET } = contributionRoutes(sessionAuth);
