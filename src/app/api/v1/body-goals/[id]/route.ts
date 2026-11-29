import { sessionAuth } from "@/server/auth";
import { bodyGoalRoutes } from "@/server/goals";

export const { PATCH } = bodyGoalRoutes(sessionAuth).item;
