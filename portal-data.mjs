import { calculate, effectivePolicy } from './payroll.mjs';

export async function employeeAlias(company, jobId) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([company,jobId])));
  const hex = Array.from(new Uint8Array(bytes),byte => byte.toString(16).padStart(2,'0')).join('');
  return `${hex.slice(0,60)}@payroll.invalid`;
}

export const employeePayFields = {
  basic:'Basic salary', allowance:'Monthly allowances', overtime:'Overtime', doubleOvertime:'Double overtime',
  saturdayOvertime:'Saturday Additional OT', poyaPay:'Poya pay', attendanceAllowance:'Attendance Allowance',
  leaveAllowance:'Leave Allowance', salesAllowance:'Sales Allowance', additionalEarnings:'Other earnings',
  gross:'Gross pay', employeeEPF:'Employee EPF', leaveDeduction:'No-pay leave deduction',
  advances:'Advance recovery', otherDeductions:'Other deductions', net:'Net before tax',
  employerEPF:'Employer EPF', employerETF:'Employer ETF',
};

function dailyDetails(day,person,policy) {
  if (day.exception) return { status:'Needs review' };
  if (!day.interval || day.worked == null) return { status:day.leave ? 'Leave' : 'No payable attendance' };
  const { regular,ot,double } = day.counts;
  const saturday = new Date(day.date).getUTCDay() === 6;
  const fullDay = day.worked >= (saturday ? 240 : 480);
  const basis = person.pay.otBasis;
  const rate = (minutes,multiplier) => Math.round(basis * minutes * multiplier / (policy.divisor * policy.standard * 100));
  return {
    status:day.leave ? 'Worked with half-day leave' : 'Worked',
    inSeconds:day.interval.start, outSeconds:day.interval.end, worked:day.worked,
    regular,ot,double, otPay:rate(ot,policy.ot), doublePay:rate(double,policy.double),
    saturdayPay:policy.groMarket && saturday && fullDay ? rate(180,150) : 0,
    poyaPay:policy.groMarket && fullDay && policy.holidays.includes(day.date) ? Math.round(person.pay.basic / 30) : 0,
  };
}

export function portalMonth(draft) {
  const policy = draft.snapshot?.policy || effectivePolicy(draft.policy,draft.rulesConfirmed);
  return calculate(draft,draft.roster).people.filter(person => person.pay && !person.identityPending).map(person => {
    const pay = Object.fromEntries(Object.keys(employeePayFields).filter(key => Number.isSafeInteger(person.pay[key]))
      .map(key => [key,person.pay[key]]));
    if (pay.additionalEarnings) pay.additionalEarnings -= (pay.leaveAllowance || 0) + (pay.salesAllowance || 0);
    return {
      job_id:person.id,name:person.name,approved:!!draft.snapshot,pay,
      days:person.days.map(day => ({
        date:day.date,regular:day.counts.regular,ot:day.counts.ot,double:day.counts.double,
        details:dailyDetails(day,person,policy),
      })),
    };
  });
}
