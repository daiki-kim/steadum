import { sessionAuth } from "@/server/auth";
import { bodyRecordRoutes } from "@/server/body";

export const { GET, PUT, DELETE } = bodyRecordRoutes(sessionAuth).item;
