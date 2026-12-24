import test from 'node:test';
import assert from 'node:assert/strict';
import {newestFirst} from '../dist/model-order.js';

const order=ids=>ids.map(id=>({id,name:id})).sort(newestFirst).map(({id})=>id);

test('the newest models come first, whatever a name says about sizes and dates',()=>{
  assert.deepEqual(order(['chat-latest','gpt-4.1','gpt-4o-2024-08-06','gpt-5.1','gpt-6-sol','gpt-oss-120b','gpt-6.3-astra','gpt-6.2-sol']),
    ['gpt-6.3-astra','gpt-6.2-sol','gpt-6-sol','gpt-5.1','gpt-4.1','gpt-4o-2024-08-06','chat-latest','gpt-oss-120b']);
  assert.deepEqual(order(['claude-haiku-4-5-20251001','claude-opus-5','claude-opus-5-6','claude-fable-5-2']),
    ['claude-opus-5-6','claude-fable-5-2','claude-opus-5','claude-haiku-4-5-20251001']);
  assert.deepEqual(order(['openai/gpt-5.1','anthropic/claude-opus-5','openai/gpt-6','google/gemma-4-26b-a4b-it']),
    ['anthropic/claude-opus-5','google/gemma-4-26b-a4b-it','openai/gpt-6','openai/gpt-5.1']);
});
