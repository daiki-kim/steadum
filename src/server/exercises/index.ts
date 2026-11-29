export { exerciseRoutes } from "./routes";
export {
  createExerciseSchema,
  listExercisesQuerySchema,
  updateExerciseSchema,
  type CreateExercise,
  type Exercise,
  type ListExercisesQuery,
  type UpdateExercise,
} from "./schema";
export { createExercise, getExercise, listExercises, updateExercise, type Executor } from "./service";
