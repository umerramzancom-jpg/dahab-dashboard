export interface Campaign {
  id: string; name: string; product_id: string | null; objective: string | null; budget_type: 'ABO' | 'CBO';
  status: 'draft' | 'active' | 'paused' | 'completed'; start_date: string | null; end_date: string | null;
  winning_multiplier: number; min_purchases: number; min_spend: number; min_days: number;
  source?: 'manual' | 'meta';       // 'meta' = imported by the Meta Ads integration: only the product link and winner rules can be edited
}
export interface AdSet {
  id: string; campaign_id: string; name: string; audience_hypothesis: string | null; targeting_type: string | null;
  audience_description: string | null; daily_budget: number | null; start_date: string | null; end_date: string | null; status: string;
}
export interface Ad {
  id: string; ad_set_id: string; name: string; creative_type: string | null; creative_angle: string | null;
  primary_text: string | null; headline: string | null; destination_url: string | null; status: string;
}
