import { sessionAuth } from "@/server/auth";
import { mealRoutes } from "@/server/meals";

export const { day: GET } = mealRoutes(sessionAuth);
