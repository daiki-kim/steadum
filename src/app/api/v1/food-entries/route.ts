import { sessionAuth } from "@/server/auth";
import { mealRoutes } from "@/server/meals";

export const { create: POST } = mealRoutes(sessionAuth);
