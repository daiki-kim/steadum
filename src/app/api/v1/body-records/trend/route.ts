import { sessionAuth } from "@/server/auth";
import { bodyRecordRoutes } from "@/server/body";

export const { GET } = bodyRecordRoutes(sessionAuth).trend;
