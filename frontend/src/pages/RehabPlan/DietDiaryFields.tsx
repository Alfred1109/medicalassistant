import VoiceInput from '../../components/common/VoiceInput';
import { Box, Chip, Stack, MenuItem, TextField, Typography } from '@mui/material';
import { useInterface } from '../../interface/InterfaceProvider';
import type { DietDiaryEntry, MealEstimate } from '../../services/rehabPublications';

const meals: Record<DietDiaryEntry['meal_type'], [string, string]> = {
  breakfast: ['早餐', 'Breakfast'],
  lunch: ['午餐', 'Lunch'],
  dinner: ['晚餐', 'Dinner'],
  snack: ['加餐', 'Snack'],
  other: ['其他', 'Other'],
};

export function DietDiaryFields({ mealType, food, disabled, onMealType, onFood }: {
  mealType: DietDiaryEntry['meal_type'] | '';
  food: string;
  disabled: boolean;
  onMealType: (value: DietDiaryEntry['meal_type']) => void;
  onFood: (value: string) => void;
}) {
  const { text } = useInterface();
  return <>
    <TextField select required size="small" label={text('餐次', 'Meal')} value={mealType} disabled={disabled}
      onChange={event => onMealType(event.target.value as DietDiaryEntry['meal_type'])}>
      {Object.entries(meals).map(([value, [zh, en]]) => <MenuItem key={value} value={value}>{text(zh, en)}</MenuItem>)}
    </TextField>
    <TextField required label={text('食物及份量', 'Foods and portions')} value={food} multiline minRows={2} disabled={disabled}
      inputProps={{ maxLength: 1500 }} onChange={event => onFood(event.target.value)} />
    <VoiceInput value={food} disabled={disabled} limit={1500} onChange={onFood} />
  </>;
}

export function DietDiaryDetails({ meal }: { meal?: DietDiaryEntry | null }) {
  const { text } = useInterface();
  if (!meal) return null;
  const [zh, en] = meals[meal.meal_type] ?? meals.other;
  return <Stack spacing={1}><Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
    <strong>{text(zh, en)}</strong>{' · '}{meal.food_and_portions}
  </Typography>{meal.estimate && <Nutrition estimate={meal.estimate} />}</Stack>;
}

export function Nutrition({ estimate }: { estimate: MealEstimate }) {
  const { text } = useInterface();
  return <Box>
    <Typography variant="subtitle2">{text('本餐估算', 'Meal estimate')} · {estimate.kcal} kcal</Typography>
    <Stack direction="row" gap={1} flexWrap="wrap" sx={{ mt: 1 }}>
      <Chip size="small" label={text('蛋白质', 'Protein') + ' ' + estimate.protein_g + ' g'} />
      <Chip size="small" label={text('脂肪', 'Fat') + ' ' + estimate.fat_g + ' g'} />
      <Chip size="small" label={text('碳水', 'Carbs') + ' ' + estimate.carbs_g + ' g'} />
    </Stack>
  </Box>;
}
