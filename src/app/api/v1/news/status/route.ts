import { sessionAuth } from "@/server/auth";
import { newsRoutes } from "@/server/news";

export const { GET } = newsRoutes(sessionAuth).status;
