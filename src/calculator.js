/**
 * nBBangCalculator - Settlement Calculator
 * 차수별 1/N 정산 계산 엔진
 */

/**
 * 차수별 정산 계산 (1원 단위, 정수 연산)
 *
 * 원칙
 *  - 모든 금액은 정수(원)로만 계산한다. 소수점·반올림이 없으므로
 *    "각자 몫의 합 = 차수 총액", "송금 합계 = 받을 돈 합계"가 항상 1원까지 맞는다.
 *  - 1/N로 나누어떨어지지 않는 끝전(나머지)은 끝전 부담자 한 명이 낸다.
 *    끝전 부담자: options.remainderBearerId → 그 차수 결제자 → 그 차수 첫 참여자 순으로,
 *    그 차수에 참석한 사람 중에서 정한다.
 *  - 결제자는 그 차수에 참석하지 않았어도 결제한 금액 전부를 돌려받는다.
 *
 * @param {Array} participants - [{id, name}]
 * @param {Array} rounds - [{id, name, totalAmount, foodAmount, drinkAmount, beverageAmount, splitDrink,
 *                           payerId, participantIds, drinkerIds, beveragerIds, noFoodIds}]
 * @param {Object} [options] - { remainderBearerId }
 * @returns {Object} { matrix, totals, notes, transfers, remainders, warnings, balances }
 */
export function calculateSettlement(participants, rounds, options = {}) {
    const { remainderBearerId = null } = options;
    const participantIdSet = new Set(participants.map(p => p.id));

    // 참여자별 잔액 (양수 = 받을 돈, 음수 = 보낼 돈) — 정수
    const balances = {};
    participants.forEach(p => { balances[p.id] = 0; });

    // 차수별 참여자별 금액 매트릭스
    const matrix = {};
    participants.forEach(p => {
        matrix[p.id] = {};
        rounds.forEach(r => { matrix[p.id][r.id] = null; }); // null = 미참여
    });

    const notes = {};
    participants.forEach(p => { notes[p.id] = []; });

    const remainders = []; // [{roundId, roundName, toId, amount}]
    const warnings = [];

    rounds.forEach(round => {
        const roundName = round.name || `${round.id}차`;
        const participantIds = round.participantIds || [];
        const roundParticipants = participants.filter(p => participantIds.includes(p.id));
        const totalPaid = getRoundTotal(round);

        if (roundParticipants.length === 0) {
            if (totalPaid !== 0) warnings.push(`${roundName}: 참여자가 없어 정산에서 뺐어요`);
            return;
        }

        // 1) 금액을 나눌 묶음(bucket) 만들기
        const buckets = [];
        if (round.splitDrink) {
            const drinkerIds = round.drinkerIds || [];
            const beveragerIds = round.beveragerIds || [];
            const noFoodIds = round.noFoodIds || [];
            buckets.push({
                label: '음식값',
                amount: toWon(round.foodAmount),
                members: roundParticipants.filter(p => !noFoodIds.includes(p.id)),
            });
            buckets.push({
                label: '술값',
                amount: toWon(round.drinkAmount),
                members: roundParticipants.filter(p => drinkerIds.includes(p.id)),
            });
            buckets.push({
                label: '음료값',
                amount: toWon(round.beverageAmount),
                // 음주자는 음료값을 내지 않으므로 음료 인원에서도 뺀다 (인원과 부과 대상 일치)
                members: roundParticipants.filter(p => beveragerIds.includes(p.id) && !drinkerIds.includes(p.id)),
            });
        } else {
            buckets.push({ label: '총 금액', amount: toWon(round.totalAmount), members: roundParticipants });
        }

        // 2) 묶음별 1/N (내림) — 나머지는 아래에서 한 번에 처리
        const shares = {};
        roundParticipants.forEach(p => { shares[p.id] = 0; });
        buckets.forEach(b => {
            if (b.amount === 0) return;
            let members = b.members;
            if (members.length === 0) {
                // 낼 사람이 없는 금액이 사라지지 않도록 참석자 전체로 나눈다
                members = roundParticipants;
                warnings.push(`${roundName}: ${b.label}을 낼 사람이 없어 참석자 전체로 나눴어요`);
            }
            const base = Math.floor(b.amount / members.length);
            members.forEach(p => { shares[p.id] += base; });
        });

        // 3) 끝전 = 총액 - 몫의 합 → 끝전 부담자에게
        const sumShares = roundParticipants.reduce((s, p) => s + shares[p.id], 0);
        const remainder = totalPaid - sumShares;
        if (remainder !== 0) {
            const attending = id => roundParticipants.some(p => p.id === id);
            const bearerId = attending(remainderBearerId) ? remainderBearerId
                : attending(round.payerId) ? round.payerId
                : roundParticipants[0].id;
            shares[bearerId] += remainder;
            remainders.push({ roundId: round.id, roundName, toId: bearerId, amount: remainder });
            notes[bearerId].push(`${roundName} 끝전 ${remainder}원`);
        }

        // 매트릭스에 기록 (결제자 포함 모두 자기 몫 표시)
        roundParticipants.forEach(p => {
            matrix[p.id][round.id] = shares[p.id];
        });

        // 4) 잔액: 결제자는 결제액 전부를 받고, 참석자는 각자 몫을 낸다
        if (!participantIdSet.has(round.payerId)) {
            if (totalPaid !== 0) warnings.push(`${roundName}: 결제자가 지정되지 않아 송금 계산에서 뺐어요`);
            return;
        }
        balances[round.payerId] += totalPaid;
        roundParticipants.forEach(p => { balances[p.id] -= shares[p.id]; });
    });

    // 비고: 차수별 상태 표시 (음료 / 비음주 / 음식X / 참석만)
    participants.forEach(p => {
        const splitRoundsForP = rounds.filter(r =>
            r.splitDrink && (r.participantIds || []).includes(p.id)
        );
        if (splitRoundsForP.length === 0) return;

        const attendOnlyRounds = [];
        const beverageRounds = [];
        const soberEaterRounds = [];
        const noFoodDrinkerRounds = [];

        splitRoundsForP.forEach(r => {
            const isDrinker = (r.drinkerIds || []).includes(p.id);
            const isBeverager = (r.beveragerIds || []).includes(p.id);
            const noFood = (r.noFoodIds || []).includes(p.id);

            if (noFood && !isDrinker && !isBeverager) {
                attendOnlyRounds.push(r);
            } else if (isBeverager) {
                beverageRounds.push(r);
            } else if (!isDrinker && !isBeverager) {
                soberEaterRounds.push(r);
            } else if (isDrinker && noFood) {
                noFoodDrinkerRounds.push(r);
            }
        });

        const label = (rs, text, all) =>
            all ? text : `${rs.map(r => r.name || `${r.id}차`).join('·')} ${text}`;

        if (attendOnlyRounds.length > 0)
            notes[p.id].push(label(attendOnlyRounds, '참석만', attendOnlyRounds.length === splitRoundsForP.length));
        if (beverageRounds.length > 0)
            notes[p.id].push(label(beverageRounds, '음료', beverageRounds.length === splitRoundsForP.length));
        if (soberEaterRounds.length > 0)
            notes[p.id].push(label(soberEaterRounds, '비음주', soberEaterRounds.length === splitRoundsForP.length));
        if (noFoodDrinkerRounds.length > 0)
            notes[p.id].push(label(noFoodDrinkerRounds, '음식X', noFoodDrinkerRounds.length === splitRoundsForP.length));
    });

    // 총합 계산
    const totals = {};
    participants.forEach(p => {
        let sum = 0;
        rounds.forEach(r => {
            const val = matrix[p.id][r.id];
            if (val !== null) sum += val;
        });
        totals[p.id] = sum;
    });

    // 최소 송금 계산 (정수 그대로, 반올림 없음)
    const transfers = minimizeTransactions(balances, participants);

    return { matrix, totals, notes, transfers, remainders, warnings, balances };
}

/**
 * 차수 총액 (원, 정수)
 */
export function getRoundTotal(round) {
    return round.splitDrink
        ? toWon(round.foodAmount) + toWon(round.drinkAmount) + toWon(round.beverageAmount)
        : toWon(round.totalAmount);
}

/**
 * 입력값을 정수 원으로 (이전 버전 저장값·문자열 방어)
 */
function toWon(value) {
    const n = Math.round(Number(value) || 0);
    return Number.isFinite(n) ? n : 0;
}

/**
 * 최소 송금 횟수로 정산 계산 — 정수 잔액을 그대로 사용하므로
 * 송금액의 합이 받을 돈과 1원까지 일치한다.
 */
function minimizeTransactions(balances, participants) {
    const transfers = [];
    const nameMap = {};
    participants.forEach(p => { nameMap[p.id] = p.name; });

    const creditors = []; // {id, amount} — 양수
    const debtors = [];   // {id, amount} — 양수(절대값)

    // participants 순서로 순회해 결과가 항상 같은 순서로 나오게 한다
    participants.forEach(p => {
        const bal = balances[p.id] || 0;
        if (bal > 0) creditors.push({ id: p.id, amount: bal });
        else if (bal < 0) debtors.push({ id: p.id, amount: -bal });
    });

    creditors.sort((a, b) => b.amount - a.amount);
    debtors.sort((a, b) => b.amount - a.amount);

    let ci = 0;
    let di = 0;
    while (ci < creditors.length && di < debtors.length) {
        const creditor = creditors[ci];
        const debtor = debtors[di];
        const transferAmount = Math.min(creditor.amount, debtor.amount);

        transfers.push({
            from: nameMap[debtor.id],
            fromId: debtor.id,
            to: nameMap[creditor.id],
            toId: creditor.id,
            amount: transferAmount
        });

        creditor.amount -= transferAmount;
        debtor.amount -= transferAmount;
        if (creditor.amount === 0) ci++;
        if (debtor.amount === 0) di++;
    }

    return transfers;
}

/**
 * 금액 포맷 (한국 원화)
 */
export function formatAmount(amount) {
    if (amount === null || amount === undefined) return '-';
    return amount.toLocaleString('ko-KR') + '원';
}

/**
 * 카카오톡 공유용 텍스트 포맷
 */
export function formatResultText(participants, rounds, result, payerBankInfos = {}) {
    const { transfers } = result;
    const lines = [];

    // 영수증 항목 내역 (입력된 차수만)
    const roundsWithReceipts = rounds.filter(r =>
        (r.receiptItems || []).some(i => i.name || i.unitPrice > 0)
    );
    if (roundsWithReceipts.length > 0) {
        lines.push('🧾 영수증 내역');
        roundsWithReceipts.forEach(round => {
            const items = (round.receiptItems || []).filter(i => i.name || i.unitPrice > 0);
            lines.push(`\n📍 ${round.name}`);
            items.forEach(item => {
                const total = (item.quantity || 0) * (item.unitPrice || 0);
                lines.push(`  ${item.name || '(항목)'} × ${item.quantity || 0} = ${formatAmount(total)}`);
            });
            const subtotal = items.reduce((sum, i) => sum + (i.quantity || 0) * (i.unitPrice || 0), 0);
            if (subtotal > 0) lines.push(`  소계: ${formatAmount(subtotal)}`);
        });
        lines.push('');
        lines.push('─────────────────');
        lines.push('');
    }

    // 차수별 내역
    lines.push('🧾 차수별 내역');
    let grandTotal = 0;
    rounds.forEach(round => {
        const count = round.participantIds.length;
        const total = getRoundTotal(round);
        if (total === 0) return;
        grandTotal += total;
        const payer = participants.find(p => p.id === round.payerId);
        const payerStr = payer ? ` · ${payer.name} 결제` : '';
        lines.push(`${round.name}: ${formatAmount(total)} (${count}명${payerStr})`);
    });
    if (rounds.length > 1) {
        lines.push(`총 합계: ${formatAmount(grandTotal)}`);
    }
    (result.remainders || []).forEach(r => {
        const bearer = participants.find(p => p.id === r.toId);
        if (bearer) lines.push(`🪙 ${r.roundName} 끝전 ${formatAmount(r.amount)}은 ${bearer.name} 부담`);
    });

    lines.push('');
    lines.push('─────────────────');

    if (transfers.length === 0) {
        lines.push('✅ 모두 정산 완료!');
        return lines.join('\n');
    }

    lines.push('💸 송금 안내');

    // 결제자별로 묶어서 표시
    const payerIds = [...new Set(transfers.map(t => t.toId))];
    payerIds.forEach(pid => {
        const payer = participants.find(p => p.id === pid);
        if (!payer) return;
        const bankInfo = payerBankInfos[pid] || '';
        lines.push('');
        lines.push(`📌 ${payer.name}에게 보내주세요`);
        if (bankInfo.trim()) lines.push(`💳 ${bankInfo.trim()}`);
        transfers.filter(t => t.toId === pid).forEach(t => {
            lines.push(`  ${t.from} → ${formatAmount(t.amount)}`);
        });
    });

    return lines.join('\n');
}
