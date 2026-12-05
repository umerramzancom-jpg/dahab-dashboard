-- 0023: your own wording for the messages sent after a customer answers, and the tracking message sent once the order is with the courier.
-- Additive only: new nullable columns, nothing is changed or removed. Empty wording means "use Andaza's Roman Urdu default".
begin;
alter table confirmation_settings
  add column if not exists thanks_yes text check (thanks_yes is null or char_length(thanks_yes) between 1 and 500),
  add column if not exists thanks_no text check (thanks_no is null or char_length(thanks_no) between 1 and 500),
  add column if not exists tracking_text text check (tracking_text is null or char_length(tracking_text) between 1 and 800),
  add column if not exists tracking_days int not null default 4 check (tracking_days between 1 and 30);   -- usual delivery time, used to pre-fill the estimated date

alter table order_confirmations
  add column if not exists tracking_courier text check (tracking_courier is null or char_length(tracking_courier) <= 60),
  add column if not exists tracking_number text check (tracking_number is null or char_length(tracking_number) <= 60),
  add column if not exists tracking_eta date,
  add column if not exists tracking_sent_at timestamptz;

notify pgrst, 'reload schema';
commit;
