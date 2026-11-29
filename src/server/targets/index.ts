export { nutritionTargetRoutes } from "./routes";
export {
  presentTarget,
  saveTargetSchema,
  TARGET_CALORIES_MAX,
  TARGET_CALORIES_MIN,
  TARGET_GRAMS_MAX,
  targetQuerySchema,
  targetValuesSchema,
  type NutritionTarget,
  type TargetValues,
} from "./schema";
export { getCurrentTarget, getTargetForDate, listTargets, ownerToday, setTarget, type Executor } from "./service";
