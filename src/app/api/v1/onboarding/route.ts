import { sessionAuth } from "@/server/auth";
import { onboardingRoutes } from "@/server/onboarding";

export const { GET } = onboardingRoutes(sessionAuth).view;
