export interface AccountView {
  id?: number;
  email: string;
  balanceFen: number;
  modelMarkup?: number;
}

export type Profile = { id?: number; email: string; balance_fen: number; model_markup?: unknown };

/** Older sites give us the balance without a model price. They may still charge a multiplier. */
export function accountView({ id, email, balance_fen, model_markup }: Profile): AccountView {
  const modelMarkup =
    typeof model_markup === 'number' && Number.isFinite(model_markup) && model_markup >= 1
      ? model_markup
      : undefined;
  return { id, email, balanceFen: balance_fen, modelMarkup };
}
