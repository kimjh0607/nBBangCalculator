// 실행: npm test  (Node 18+ 내장 테스트 러너)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateSettlement, getRoundTotal } from '../src/calculator.js';

const people = n => Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}` }));

// 공통 검증: 1원 단위까지 전부 맞는지
function assertExact(participants, rounds, result) {
    const { matrix, totals, transfers, balances } = result;
    rounds.forEach(r => {
        const sum = participants.reduce((s, p) => s + (matrix[p.id][r.id] ?? 0), 0);
        assert.equal(sum, getRoundTotal(r), `${r.name}: 몫의 합 ≠ 총액`);
    });
    const grand = rounds.reduce((s, r) => s + getRoundTotal(r), 0);
    assert.equal(Object.values(totals).reduce((a, b) => a + b, 0), grand, '총합 ≠ 전체 결제액');
    Object.values(matrix).forEach(row => Object.values(row).forEach(v => {
        if (v !== null) assert.ok(Number.isInteger(v), `정수가 아님: ${v}`);
    }));
    // 송금을 실제로 해보면 모두 0이 되어야 한다
    const after = { ...balances };
    assert.equal(Object.values(after).reduce((a, b) => a + b, 0), 0, '잔액 합 ≠ 0');
    transfers.forEach(t => {
        assert.ok(Number.isInteger(t.amount) && t.amount > 0);
        after[t.fromId] += t.amount;
        after[t.toId] -= t.amount;
    });
    Object.entries(after).forEach(([id, v]) => assert.equal(v, 0, `${id} 송금 후 잔액 ${v}원`));
}

const round = (o) => ({
    id: 1, name: '1차', totalAmount: 0, foodAmount: 0, drinkAmount: 0, beverageAmount: 0,
    splitDrink: false, payerId: 'p1', drinkerIds: [], beveragerIds: [], noFoodIds: [], ...o,
});

test('10,000원 3명: 끝전 1원은 지정한 사람이 낸다', () => {
    const ps = people(3);
    const rs = [round({ totalAmount: 10000, participantIds: ['p1', 'p2', 'p3'] })];
    const r = calculateSettlement(ps, rs, { remainderBearerId: 'p2' });
    assertExact(ps, rs, r);
    assert.deepEqual([r.matrix.p1[1], r.matrix.p2[1], r.matrix.p3[1]], [3333, 3334, 3333]);
    assert.deepEqual(r.remainders, [{ roundId: 1, roundName: '1차', toId: 'p2', amount: 1 }]);
});

test('부담자 미지정이면 결제자가 끝전을 낸다', () => {
    const ps = people(3);
    const rs = [round({ totalAmount: 100000, participantIds: ['p1', 'p2', 'p3'], payerId: 'p3' })];
    const r = calculateSettlement(ps, rs);
    assertExact(ps, rs, r);
    assert.equal(r.matrix.p3[1], 33334);
});

test('부담자가 그 차수에 없으면 결제자, 결제자도 없으면 첫 참석자', () => {
    const ps = people(4);
    const rs = [
        round({ id: 1, name: '1차', totalAmount: 10001, participantIds: ['p2', 'p3', 'p4'], payerId: 'p3' }),
        round({ id: 2, name: '2차', totalAmount: 10001, participantIds: ['p2', 'p3', 'p4'], payerId: 'p1' }),
    ];
    const r = calculateSettlement(ps, rs, { remainderBearerId: 'p1' });
    assertExact(ps, rs, r);
    assert.equal(r.remainders[0].toId, 'p3');
    assert.equal(r.remainders[1].toId, 'p2');
});

test('결제자가 그 차수에 참석하지 않아도 전액을 돌려받는다', () => {
    const ps = people(3);
    const rs = [round({ totalAmount: 30000, participantIds: ['p2', 'p3'], payerId: 'p1' })];
    const r = calculateSettlement(ps, rs);
    assertExact(ps, rs, r);
    assert.equal(r.balances.p1, 30000);
});

test('음주 구분: 음식·술·음료 나머지가 모두 1원까지 맞는다', () => {
    const ps = people(7);
    const all = ps.map(p => p.id);
    const rs = [round({
        splitDrink: true, foodAmount: 123457, drinkAmount: 98765, beverageAmount: 8001,
        participantIds: all, drinkerIds: ['p1', 'p2', 'p3', 'p4'], beveragerIds: ['p5', 'p6'],
        noFoodIds: ['p7'], payerId: 'p4',
    })];
    const r = calculateSettlement(ps, rs, { remainderBearerId: 'p1' });
    assertExact(ps, rs, r);
    assert.equal(r.remainders[0].toId, 'p1');
});

test('술값은 있는데 음주자가 없으면 참석자 전체로 나누고 경고한다', () => {
    const ps = people(3);
    const rs = [round({
        splitDrink: true, foodAmount: 30000, drinkAmount: 20000,
        participantIds: ['p1', 'p2', 'p3'], drinkerIds: [],
    })];
    const r = calculateSettlement(ps, rs);
    assertExact(ps, rs, r);
    assert.equal(r.warnings.length, 1);
});

test('음주자이면서 음료 목록에도 있는 예전 데이터도 맞는다', () => {
    const ps = people(3);
    const rs = [round({
        splitDrink: true, foodAmount: 0, drinkAmount: 9000, beverageAmount: 5000,
        participantIds: ['p1', 'p2', 'p3'], drinkerIds: ['p1', 'p2'], beveragerIds: ['p2', 'p3'],
    })];
    const r = calculateSettlement(ps, rs);
    assertExact(ps, rs, r);
    assert.equal(r.matrix.p3[1], 5000);
});

test('여러 차수·여러 결제자 무작위 500회', () => {
    let seed = 42;
    const rand = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let t = 0; t < 500; t++) {
        const ps = people(2 + rand(9));
        const ids = ps.map(p => p.id);
        const rs = Array.from({ length: 1 + rand(4) }, (_, i) => {
            const part = ids.filter(() => rand(4) > 0);
            if (part.length === 0) part.push(ids[0]);
            const split = rand(2) === 1;
            return round({
                id: i + 1, name: `${i + 1}차`, splitDrink: split, payerId: ids[rand(ids.length)],
                totalAmount: 1000 + rand(300000), foodAmount: rand(200000), drinkAmount: rand(150000),
                beverageAmount: rand(20000), participantIds: part,
                drinkerIds: part.filter(() => rand(2)), beveragerIds: part.filter(() => rand(3) === 0),
                noFoodIds: part.filter(() => rand(5) === 0),
            });
        });
        const r = calculateSettlement(ps, rs, { remainderBearerId: ids[rand(ids.length)] });
        assertExact(ps, rs, r);
    }
});
