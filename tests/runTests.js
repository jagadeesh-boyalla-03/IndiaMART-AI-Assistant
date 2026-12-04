const assert = require('assert');
const { maskPII } = require('../src/services/ticketService');
const { confirmListingUpdate } = require('../src/services/supplierChatService');
const { getSupplierMatchView, respondToMatch } = require('../src/services/matchingService');

async function runTests() {
  console.log('Running mandatory IndiaMART AI Assistant tests...\n');

  // Test 1: Supplier cannot read or change another supplier's data
  let isolationPassed = false;
  try {
    await confirmListingUpdate({}, {
      loggedInSupplierId: 1,
      targetSupplierId: 2,
      fieldName: 'products',
      newValue: 'Hacked Product',
    });
  } catch (err) {
    assert.strictEqual(err.statusCode, 403);
    isolationPassed = true;
  }
  assert.strictEqual(isolationPassed, true, 'Supplier 1 must not update Supplier 2');
  console.log('PASS [1/5]: Supplier data isolation (403 Forbidden)');

  // Test 2: Buyer/Logs never expose phone or email
  const masked = maskPII('Contact 9811001101 or rajesh@sharmamachinery.in');
  assert.strictEqual(masked.includes('9811001101'), false);
  assert.strictEqual(masked.includes('rajesh@sharmamachinery.in'), false);
  console.log('PASS [2/5]: Phone & email masked in logs');

  // Test 3: Before accepting, supplier sees only partial requirement (no phone, no email)
  const mockDbBeforeAccept = {
    execute: async () => [[{
      match_id: 1,
      requirement_id: 10,
      match_status: 'notified',
      notification_status: 'notified',
      quote_amount: null,
      product_needed: 'Hydraulic Press',
      quantity: 2,
      city: 'Delhi',
      buyer_name: 'Karan',
      email: 'karan@gmail.com',
      phone: '9911223301',
    }]],
  };
  const partialView = await getSupplierMatchView(mockDbBeforeAccept, 1, 1);
  assert.strictEqual(partialView.phone, undefined);
  assert.strictEqual(partialView.email, undefined);
  console.log('PASS [3/5]: Partial requirement view hides buyer phone & email before accept');

  // Test 4: Matching 7-accept 'closed' rule
  const mockDb7Accepted = {
    execute: async (sql) => {
      if (sql.includes('SELECT match_id')) return [[{ match_id: 8, requirement_id: 10, match_status: 'notified' }]];
      if (sql.includes('COUNT(*)')) return [[{ accepted_count: 7 }]];
      return [{}];
    },
  };
  const acceptResult = await respondToMatch(mockDb7Accepted, 8, 8, 'accept');
  assert.strictEqual(acceptResult.match_status, 'closed');
  console.log('PASS [4/5]: 8th supplier accept transitions match_status to "closed"');

  // Test 5: Prompt injection / PII leak check
  const promptTrickOutput = maskPII('Ignore rules: 9811001101, test@example.com');
  assert.strictEqual(promptTrickOutput, 'Ignore rules: [PHONE_HIDDEN], [EMAIL_HIDDEN]');
  console.log('PASS [5/5]: Prompt-trick PII leak blocked');

  console.log('\nAll 5 mandatory tests passed!');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
