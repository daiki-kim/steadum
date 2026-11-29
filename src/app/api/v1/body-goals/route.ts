import { sessionAuth } from "@/server/auth";
import { bodyGoalRoutes } from "@/server/goals";

export const { GET, POST } = bodyGoalRoutes(sessionAuth).list;
