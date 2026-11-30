export const TARGETING = [['interest', 'Interest targeting'], ['broad', 'Broad targeting'], ['lookalike', 'Lookalike audience'], ['age', 'Age-based targeting'], ['geographic', 'Geographic targeting'], ['custom', 'Custom audience']] as const;
export const CREATIVES = [['video', 'Video'], ['image', 'Image'], ['carousel', 'Carousel'], ['ugc', 'UGC'], ['testimonial', 'Testimonial'], ['demo', 'Product demonstration']] as const;
export const STATUSES = ['draft', 'active', 'paused', 'completed'] as const;
export const labelOf = (list: readonly (readonly [string, string])[], v: string | null) => list.find((x) => x[0] === v)?.[1] ?? '—';
export const VERDICT_LABEL = {
  below_breakeven: 'Below breakeven', needs_more_data: 'Needs more data', potential_winner: 'Potential winner',
  confirmed_winner: 'Confirmed testing winner', no_viable_breakeven: 'No viable breakeven',
} as const;
export const VERDICT_TONE = {
  below_breakeven: 'bg-red-100 text-red-900', needs_more_data: 'bg-champagne/60 text-charcoal', potential_winner: 'bg-amber-100 text-amber-900',
  confirmed_winner: 'bg-green-200 text-green-900', no_viable_breakeven: 'bg-red-100 text-red-900',
} as const;
