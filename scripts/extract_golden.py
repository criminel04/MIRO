"""Extract golden fixtures (inputs + expected outputs) from v1.1.1 workbooks. READ-ONLY on the source files.
Usage: python3 -I extract_golden.py OUT_DIR file1.xlsx [file2.xlsx ...]
Expected values are the LibreOffice-recalculated cached values stored in each workbook."""
import sys, json, os, hashlib, openpyxl

def num(v):
    return v if isinstance(v,(int,float)) and not isinstance(v,bool) else None

def extract(path):
    wb = openpyxl.load_workbook(path)           # formulas (inputs are plain values)
    wv = openpyxl.load_workbook(path, data_only=True)
    S, Sv = wb['SETTINGS'], wv['SETTINGS']
    c = lambda ws, a: ws[a].value
    st = {k: c(S, a) for k, a in dict(currency='C14', areaUnit='C16', distanceUnit='C17', crewSize='C20', laborRate='C21', employerPct='C22',
        hoursPerCrewDay='C23', crewDayRoundStep='C24', payTravel='C25', travelCostPerUnit='C28', travelSpeed='C29', mobilizationFee='C30',
        machines='C33', fuelPerMachineHour='C34', wearPerMachineHour='C35', overheadPct='C38', overheadFixedPerJob='C39',
        overheadFixedPerCrewDay='C40', contingencyPct='C41', minMargin='C44', conservativeMargin='C45', targetMargin='C46',
        premiumMargin='C47', minJobCharge='C48', roundStep='C49', taxRate='C50').items()}
    if any(st[k] is None for k in ('crewSize','laborRate','hoursPerCrewDay')):   # blank template: nothing to compare
        return None
    st['payTravelTime'] = (st.pop('payTravel') == 'Yes')
    for k in list(st):
        if st[k] is None: st[k] = 0
    L = wb['LIBRARY']; lib = []
    for r in range(5, 45):
        if L.cell(r,2).value:
            lib.append(dict(name=L.cell(r,2).value, unit=L.cell(r,4).value, productionRate=L.cell(r,5).value or 0,
                crewOverride=L.cell(r,6).value, laborRateOverride=L.cell(r,7).value, chemicalPerUnit=L.cell(r,8).value or 0,
                consumablePerUnit=L.cell(r,9).value or 0, minCharge=L.cell(r,10).value))
    LB = wb['LABOR']
    fac = dict(condition={}, access={}, height={}, obstruction={})
    for r in range(6, 11):
        if LB.cell(r,2).value: fac['condition'][LB.cell(r,2).value] = LB.cell(r,3).value
        if LB.cell(r,5).value: fac['access'][LB.cell(r,5).value] = LB.cell(r,6).value
        if LB.cell(r,8).value: fac['height'][LB.cell(r,8).value] = LB.cell(r,9).value
        if LB.cell(r,11).value: fac['obstruction'][LB.cell(r,11).value] = LB.cell(r,12).value
    SI = wb['SITE']; zones = []
    for i in range(40):
        r = 16 + i
        name, svc, qty, unit = SI.cell(r,3).value, SI.cell(r,4).value, SI.cell(r,5).value, SI.cell(r,6).value
        if not (name or svc or qty is not None):
            continue
        lr = 33 + i
        water = SI.cell(r,11).value
        zones.append(dict(id=f'z{i+1}', name=name or '(unnamed)', group=SI.cell(r,2).value, service=svc or '', quantity=qty if isinstance(qty,(int,float)) else None,
            unit=unit or '', condition=SI.cell(r,7).value, access=SI.cell(r,8).value, height=SI.cell(r,9).value, obstruction=SI.cell(r,10).value,
            waterOk=(False if (water in (None,'') or str(water).startswith('Unknown') or not SI.cell(r,8).value) else True), setupHours=num(SI.cell(r,14).value) or 0, teardownHours=num(LB.cell(lr,14).value) or 0, additionalHours=num(LB.cell(lr,15).value) or 0,
            _waterText=water, _accessText=SI.cell(r,8).value))
    site = dict(distanceOneWay=num(SI['C8'].value) or 0)
    if num(SI['C9'].value): site['tripsOverride'] = SI['C9'].value
    if num(SI['G8'].value): site['crewOverride'] = SI['G8'].value
    C = wb['COSTS']; extras = []
    def grab(rows, cat):
        for r in rows:
            q, u = C.cell(r,4).value, C.cell(r,5).value
            if isinstance(q,(int,float)) and isinstance(u,(int,float)) and (q or u):
                extras.append(dict(label=str(C.cell(r,2).value or ''), quantity=q, unitRate=u, category=cat))
    grab(range(13,18),'chemical'); grab(range(18,21),'consumable'); grab(range(34,38),'rental'); grab(range(41,46),'other')
    B, Bv = wb['BID'], wv['BID']
    LBv, Cv = wv['LABOR'], wv['COSTS']
    scen = {}
    for key, col in (('conservative','C'),('target','D'),('premium','E')):
        scen[key] = dict(margin=Bv[f'{col}22'].value, before=Bv[f'{col}23'].value, rounded=Bv[f'{col}24'].value, final=Bv[f'{col}26'].value,
                         profit=Bv[f'{col}27'].value, grossMargin=Bv[f'{col}28'].value, floorApplied=str(Bv[f'{col}25'].value).startswith('Yes'))
    exp = dict(
        area=wv['SITE']['L5'].value,
        time=dict(crewSize=LBv['D13'].value, production=LBv['D14'].value, setup=LBv['D15'].value, teardown=LBv['D16'].value, additional=LBv['D17'].value,
                  onsite=LBv['D18'].value, daysDecimal=LBv['D19'].value, daysRounded=LBv['D20'].value, trips=LBv['D21'].value, roundTrip=LBv['D22'].value,
                  travelPerTrip=LBv['D23'].value, travelHours=LBv['D24'].value, onsitePH=LBv['D25'].value, paidTravelPH=LBv['D26'].value, totalPH=LBv['D27'].value),
        lines=dict(onsiteWages=Cv['F5'].value, paidTravelWages=Cv['F6'].value, employer=Cv['F7'].value, chemLib=Cv['F11'].value, consLib=Cv['F12'].value,
                   fuel=Cv['F24'].value, wear=Cv['F25'].value, vehicle=Cv['F29'].value, mobilization=Cv['F30'].value, rental=Cv['F38'].value, other=Cv['F46'].value,
                   direct=Cv['F49'].value, ohJob=Cv['F51'].value, ohDay=Cv['F52'].value, ohPct=Cv['F53'].value, overhead=Cv['F54'].value, contingency=Cv['F55'].value, total=Cv['F56'].value),
        scenarios=scen, minimumQuote=Bv['C41'].value, targetQuote=Bv['C42'].value,
        health={Bv.cell(r,2).value: Bv.cell(r,3).value for r in range(46,57)},
        zoneHours=[LBv.cell(33+i,16).value for i in range(40)],
        checklist=wv['CHECKLIST']['H11'].value, requiredBlank=wv['SETTINGS']['C53'].value,
        servicesBelow=sum(1 for r in range(5,45) if wv['LIBRARY'].cell(r,13).value == 'BELOW'),
        bidStatus=Bv['C3'].value,
    )
    R, Rv = wb['RECURRING'], wv['RECURRING']
    profiles = []
    for col in 'CDEFG':
        nm, pct = R[f'{col}16'].value, R[f'{col}17'].value
        if nm and isinstance(pct,(int,float)):
            profiles.append(dict(name=nm, scopePct=pct, rental=num(R[f'{col}18'].value) or 0, other=num(R[f'{col}19'].value) or 0,
                                 expectedOnsite=Rv[f'{col}20'].value, expectedDays=Rv[f'{col}21'].value, expectedTrips=Rv[f'{col}22'].value,
                                 expectedCost=Rv[f'{col}36'].value, expectedBid=Rv[f'{col}38'].value, expectedDirect=Rv[f'{col}33'].value))
    recurring = dict(marginUsed=Rv['C8'].value, minChargeUsed=Rv['C10'].value, profiles=profiles)
    sel = dict(scenario=B['C35'].value, manual=num(B['F23'].value))
    return dict(source=os.path.basename(path), sha256=hashlib.sha256(open(path,'rb').read()).hexdigest(), settings=st, library=lib, factors=fac,
                zones=zones, site=site, extras=extras, recurring=recurring, selection=sel, expected=exp)

if __name__ == '__main__':
    out = sys.argv[1]; os.makedirs(out, exist_ok=True); n = 0
    for p in sys.argv[2:]:
        d = extract(p)
        if d is None: print('skip (blank template)', p); continue
        name = os.path.splitext(os.path.basename(p))[0]
        json.dump(d, open(os.path.join(out, name + '.json'), 'w'), indent=1, default=str); n += 1
    print('fixtures written:', n)
