import { sessionAuth } from "@/server/auth";
import { onboardingRoutes } from "@/server/onboarding";

export const { POST } = onboardingRoutes(sessionAuth).replay;
