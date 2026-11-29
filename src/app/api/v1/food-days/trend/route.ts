import { sessionAuth } from "@/server/auth";
import { nutritionTrendRoutes } from "@/server/aggregates/nutrition-trend";

export const { GET } = nutritionTrendRoutes(sessionAuth);
