import { sessionAuth } from "@/server/auth";
import { newsRoutes } from "@/server/news";

export const { PUT } = newsRoutes(sessionAuth).seen;
