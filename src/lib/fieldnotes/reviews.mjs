import { applyShoppingFeedback } from './feedback-state.mjs';
import { reviewStorageKey } from './storage.mjs';

const actions = { liked: 'positive', watching: 'watch', rejected: 'negative', new: 'reset' };

/** Quick reasons from the swipe deck and details panel. Labels go into the feedback text. */
export const REVIEW_REASONS = {
  fit: 'Wrong fit or size', price: 'Too expensive', style: 'Not my style', condition: 'Condition', color: 'Color',
  similar: 'Have something similar', fees: 'Fees or shipping', photos: 'Not enough to judge', brand: 'Not this brand',
  'love-style': 'Love the style', 'good-price': 'Good price', 'should-fit': 'Should fit well', rare: 'Hard to find',
};

export function validateReview(value) {
  const { id, status, note = '', reasons } = value ?? {};
  if (!(typeof id === 'string' && id.length > 0 && id.length <= 256 && typeof status === 'string' && Object.hasOwn(actions, status) && typeof note === 'string' && note.length <= 2000)) return null;
  if (reasons === undefined) return { id, status, note };
  if (!Array.isArray(reasons) || reasons.length > 6 || new Set(reasons).size !== reasons.length || !reasons.every((r) => typeof r === 'string' && Object.hasOwn(REVIEW_REASONS, r))) return null;
  return reasons.length ? { id, status, note, reasons } : { id, status, note };
}

// Feedback text the clothing pipeline reads: the note, else the action, plus any reasons.
const feedbackText = (input) => `${input.note || `Browser: ${input.status}`}${input.reasons?.length ? ` · reasons: ${input.reasons.map((r) => REVIEW_REASONS[r]).join(', ')}` : ''}`;
export async function saveReview(store, item, input, manifest) {
  const key = reviewStorageKey(item.reviewKey);
  for (let attempt = 0; attempt < 8; attempt++) {
    const raw = await store.get(key), previous = raw ? JSON.parse(raw) : { state: { status: item.status, reviewNote: item.reviewNote ?? '' }, events: [], revision: 0 };
    const result = applyShoppingFeedback({ version: 1, candidates: { [input.id]: previous.state }, stats: { feedbackEvents: 0 } }, { candidateIds: [input.id], intents: [actions[input.status]], raw: feedbackText(input), needsReview: false }, manifest);
    const state = result.state.candidates[input.id];
    state.reviewNote = input.note || previous.state.reviewNote || '';
    state.reviewReasons = input.status === 'new' ? [] : input.reasons ?? [];
    if (input.status === 'new') { state.status = 'new'; state.signals = []; }
    const next = { revision: previous.revision + 1, state, events: [...previous.events, result.event] };
    if (await store.compareAndSwap(key, raw, JSON.stringify(next))) return true;
  }
  return false;
}
