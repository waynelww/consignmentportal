-- Run against a scratch database after roles.sql, stubs.sql and the migration. Not applied to production.
CREATE OR REPLACE FUNCTION pg_temp.ok(cond boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF NOT cond THEN RAISE EXCEPTION 'ASSERT FAILED: %', label; END IF;
  RAISE NOTICE 'ok: %', label;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.expect_err(sql text, needle text, label text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE msg text;
BEGIN
  BEGIN
    EXECUTE sql;
    RAISE EXCEPTION 'ASSERT FAILED (no error): %', label;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS msg = MESSAGE_TEXT;
    IF msg NOT LIKE '%' || needle || '%' THEN RAISE EXCEPTION 'ASSERT FAILED (wrong error "%"): %', msg, label; END IF;
    RAISE NOTICE 'ok (expected error): %', label;
  END;
END $$;

DO $t$
DECLARE
  cm uuid := '204fd1da-b517-4651-81ba-58785b373053';
  a uuid; b uuid; c uuid; d uuid;
  s1 uuid; s2 uuid; s3 uuid;
  sh1 uuid; sh2 uuid; sh3 uuid; sale1 uuid; res jsonb; n int;
  cl uuid := gen_random_uuid();
BEGIN
  INSERT INTO products (sku,name,category,selling_price,is_active) VALUES ('A18','Plain Series - Grey (Ankle)','ankle',12,true) RETURNING id INTO a;
  INSERT INTO products (sku,name,category,selling_price,is_active) VALUES ('A19','Plain Series - Red (Ankle)','ankle',12,true) RETURNING id INTO b;
  INSERT INTO products (sku,name,category,selling_price,is_active) VALUES ('PATCHES','(RM4) Per Patches','ankle',4,true) RETURNING id INTO c;
  INSERT INTO products (sku,name,category,selling_price,is_active) VALUES ('C10','Xocks x Luwis — Socks (Ankle)','ankle',12,true) RETURNING id INTO d;
  INSERT INTO location_stock VALUES (cm,a,10,now()),(cm,b,5,now()),(cm,d,3,now());
  PERFORM pg_temp.ok((SELECT active FROM cm_stock_zones WHERE product_id = d) = false, 'collab SKU zone is inactive');

  UPDATE location_stock SET quantity = quantity + 3 WHERE location_id = cm AND product_id = a;
  PERFORM pg_temp.ok((SELECT back_qty FROM cm_stock_zones WHERE product_id = a) = 13, 'Office transfer-in lands in BACK');
  UPDATE location_stock SET quantity = quantity - 3 WHERE location_id = cm AND product_id = a;

  PERFORM pg_temp.expect_err(format($q$SELECT cm_admin_adjust(NULL, %L, 'back', 1, 'x')$q$, a), 'CM:NOT_LIVE', 'no manual adjustment before go-live' ) ;
  res := cm_confirm_opening(NULL, jsonb_build_array(
    jsonb_build_object('product_id', a, 'display', 4, 'back', 6),
    jsonb_build_object('product_id', b, 'display', 0, 'back', 5)));

  INSERT INTO cm_staff (name) VALUES ('Aina') RETURNING id INTO s1;
  INSERT INTO cm_staff (name) VALUES ('Ben') RETURNING id INTO s2;
  INSERT INTO cm_staff (name) VALUES ('Chong') RETURNING id INTO s3;

  -- Opening shift of the day (float required).
  PERFORM pg_temp.expect_err(format($q$SELECT cm_open_shift(gen_random_uuid(), %L, NULL)$q$, s1), 'CM:FLOAT_REQUIRED', 'opening float required');
  res := cm_open_shift(cl, s1, 100); sh1 := (res->>'shift_id')::uuid;
  PERFORM pg_temp.ok((res->>'first_of_day')::boolean, 'first shift of the day');
  PERFORM pg_temp.ok(cm_open_shift(cl, s1, 100)->>'duplicate' = 'true', 'open shift is idempotent');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_open_shift(gen_random_uuid(), %L, 0)$q$, s2), 'CM:SHIFT_OPEN', 'only one open shift');

  -- Sales by the owner.
  res := cm_record_sale(gen_random_uuid(), sh1, s1, 'cash', 24, NULL, 0, 24, 30, 6,
    jsonb_build_array(jsonb_build_object('product_id',a,'sku','A18','name','Grey','kind','stock','qty',2,'stock_qty',2,'unit_price',12,'is_pair',true)), false);
  sale1 := (res->>'sale_id')::uuid;
  PERFORM pg_temp.ok((SELECT display_qty FROM cm_stock_zones WHERE product_id=a) = 2, 'sale takes DISPLAY');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_record_sale(gen_random_uuid(), %L, %L, 'cash', 1, NULL, 0, 1, 1, 0, '[]'::jsonb, false)$q$, sh1, s3), 'CM:NOT_ON_SHIFT', 'a PT not on the shift cannot sell');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_refill(gen_random_uuid(), %L, %L, %L)$q$, sh1, s3, jsonb_build_array(jsonb_build_object('product_id', a, 'qty', 1))::text), 'CM:NOT_ON_SHIFT', 'a PT not on the shift cannot refill');
  PERFORM cm_refill(gen_random_uuid(), sh1, s1, jsonb_build_array(jsonb_build_object('product_id', a, 'qty', 2)));
  PERFORM pg_temp.ok((SELECT display_qty || '/' || back_qty FROM cm_stock_zones WHERE product_id=a) = '4/4', 'refill BACK->DISPLAY (4/4)');
  PERFORM cm_void_sale(gen_random_uuid(), sale1, sh1, s1, 'changed mind');
  res := cm_record_sale(gen_random_uuid(), sh1, s1, 'cash', 36, NULL, 0, 36, 40, 4,
    jsonb_build_array(jsonb_build_object('product_id',a,'sku','A18','name','Grey','kind','stock','qty',3,'stock_qty',3,'unit_price',12,'is_pair',true)), false);
  PERFORM pg_temp.ok((SELECT display_qty || '/' || back_qty FROM cm_stock_zones WHERE product_id=a) = '3/4', 'after void and sale: 3/4');
  UPDATE location_stock SET quantity = quantity + 2 WHERE location_id = cm AND product_id = a;
  PERFORM pg_temp.ok((SELECT display_qty || '/' || back_qty FROM cm_stock_zones WHERE product_id=a) = '3/6', 'Office +2 lands in BACK (3/6)');
  res := cm_record_sale(gen_random_uuid(), sh1, s1, 'card', 60, NULL, 0, 60, NULL, NULL,
    jsonb_build_array(jsonb_build_object('product_id',a,'sku','A18','name','Grey','kind','stock','qty',5,'stock_qty',5,'unit_price',12,'is_pair',true)), true);
  PERFORM pg_temp.ok((SELECT shortfall FROM cm_flags WHERE sale_id = (res->>'sale_id')::uuid) = 2, 'offline overrun flagged (2)');
  res := cm_record_sale(gen_random_uuid(), sh1, s1, 'cash', 4, NULL, 0, 4, 4, 0,
    jsonb_build_array(jsonb_build_object('product_id',c,'sku','PATCHES','name','Patch','kind','patch','qty',1,'stock_qty',0,'unit_price',4,'is_pair',false)), false);

  -- HANDOVER with overlap: Aina (outgoing) counts, Ben (incoming) flags Display A18,
  -- both recount (Ben 3, Aina 3), Aina stays on as helper.
  PERFORM pg_temp.expect_err(format($q$SELECT cm_handover(gen_random_uuid(), %L, %L, %L, %L, NULL, 150, 60, %L, %L, true)$q$, sh1, s1, s2,
    jsonb_build_array(jsonb_build_object('product_id',a,'counted',4), jsonb_build_object('product_id',b,'counted',0))::text,
    ARRAY[a]::uuid[]::text, '[]'), 'CM:RECOUNT_INCOMPLETE', 'flagged SKU must be recounted');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_handover(gen_random_uuid(), %L, %L, %L, %L, NULL, 150, 60, %L, %L, true)$q$, sh1, s1, s2,
    jsonb_build_array(jsonb_build_object('product_id',a,'counted',4), jsonb_build_object('product_id',b,'counted',0))::text,
    ARRAY[a]::uuid[]::text, jsonb_build_array(jsonb_build_object('product_id',a,'count_a',3,'count_b',2))::text), 'CM:RECOUNT_MISMATCH', 'recount must match');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_handover(gen_random_uuid(), %L, %L, %L, %L, NULL, 150, 60, '{}', '[]', true)$q$, sh1, s1, s1,
    jsonb_build_array(jsonb_build_object('product_id',a,'counted',4), jsonb_build_object('product_id',b,'counted',0))::text), 'CM:SAME_PT', 'handover needs a different PT');

  cl := gen_random_uuid();
  res := cm_handover(cl, sh1, s1, s2,
    jsonb_build_array(jsonb_build_object('product_id',a,'counted',4), jsonb_build_object('product_id',b,'counted',0)),
    NULL, 150, 60, ARRAY[a]::uuid[],
    jsonb_build_array(jsonb_build_object('product_id',a,'count_a',3,'count_b',3)), true);
  sh2 := (res->>'new_shift_id')::uuid;
  PERFORM pg_temp.ok((SELECT status FROM cm_shifts WHERE id = sh1) = 'closed', 'outgoing shift closed by handover');
  PERFORM pg_temp.ok((SELECT opening_float FROM cm_shifts WHERE id = sh2) = 150, 'new shift float = counted cash (150)');
  PERFORM pg_temp.ok((SELECT role FROM cm_shift_staff WHERE shift_id = sh2 AND staff_id = s2) = 'owner', 'incoming PT owns new shift');
  PERFORM pg_temp.ok((SELECT role FROM cm_shift_staff WHERE shift_id = sh2 AND staff_id = s1) = 'helper', 'outgoing PT stays as helper');
  PERFORM pg_temp.ok((SELECT display_qty FROM cm_stock_zones WHERE product_id=a) = 3, 'agreed recount sets DISPLAY (3)');
  PERFORM pg_temp.ok((SELECT variance FROM cm_shift_counts WHERE shift_id=sh1 AND product_id=a AND zone='display') = 3, 'variance uses the agreed count (+3)');
  PERFORM pg_temp.ok((SELECT first_counted FROM cm_shift_counts WHERE shift_id=sh1 AND product_id=a AND zone='display') = 4, 'outgoing first count kept (4)');
  PERFORM pg_temp.ok((SELECT COUNT(*) FROM cm_start_checks WHERE shift_id = sh1) = 1, 'recount logged');
  PERFORM pg_temp.ok((res->>'cash_expected')::numeric = 140, 'cash expected = float + cash sales (100+36+4)');
  PERFORM pg_temp.ok(cm_handover(cl, sh1, s1, s2, '[]', NULL, 0, 0, '{}', '[]', true)->>'duplicate' = 'true', 'handover is idempotent');

  -- Helper sells on the new shift, stamped with their own id.
  res := cm_record_sale(gen_random_uuid(), sh2, s1, 'cash', 12, NULL, 0, 12, 12, 0,
    jsonb_build_array(jsonb_build_object('product_id',a,'sku','A18','name','Grey','kind','stock','qty',1,'stock_qty',1,'unit_price',12,'is_pair',true)), false);
  PERFORM pg_temp.ok((SELECT staff_id FROM cm_sales WHERE id = (res->>'sale_id')::uuid) = s1, 'helper sale stamped with helper');
  PERFORM pg_temp.ok((SELECT display_qty FROM cm_stock_zones WHERE product_id=a) = 2, 'helper sale takes DISPLAY (2)');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_record_sale(gen_random_uuid(), %L, %L, 'cash', 1, NULL, 0, 1, 1, 0, '[]'::jsonb, false)$q$, sh1, s2), 'CM:NO_OPEN_SHIFT', 'old shift is closed');

  -- Owner cannot log out; helper can, and then cannot act.
  PERFORM pg_temp.expect_err(format($q$SELECT cm_leave_shift(%L)$q$, s2), 'CM:OWNER_ON_SHIFT', 'owner cannot leave an open shift');
  PERFORM cm_leave_shift(s1);
  PERFORM pg_temp.ok((SELECT left_at IS NOT NULL FROM cm_shift_staff WHERE shift_id=sh2 AND staff_id=s1), 'helper left the shift');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_record_sale(gen_random_uuid(), %L, %L, 'cash', 1, NULL, 0, 1, 1, 0, '[]'::jsonb, false)$q$, sh2, s1), 'CM:NOT_ON_SHIFT', 'left helper cannot act');

  -- Second handover (no overlap): Ben hands to Aina, nobody stays.
  res := cm_handover(gen_random_uuid(), sh2, s2, s1,
    jsonb_build_array(jsonb_build_object('product_id',a,'counted',2), jsonb_build_object('product_id',b,'counted',0)),
    NULL, 162, 0, '{}', '[]', false);
  sh3 := (res->>'new_shift_id')::uuid;
  PERFORM pg_temp.ok((SELECT COUNT(*) FROM cm_shift_staff WHERE shift_id = sh3) = 1, 'no helper when not kept');
  PERFORM pg_temp.ok((SELECT variance FROM cm_shift_counts WHERE shift_id=sh2 AND product_id=a AND zone='display') = 0, 'no variance when counts agree');

  -- End of day: last shift, back counted, no new shift.
  res := cm_handover(gen_random_uuid(), sh3, s1, NULL,
    jsonb_build_array(jsonb_build_object('product_id',a,'counted',2), jsonb_build_object('product_id',b,'counted',0)),
    jsonb_build_array(jsonb_build_object('product_id',a,'counted',6), jsonb_build_object('product_id',b,'counted',5)),
    162, 0, '{}', '[]', false);
  PERFORM pg_temp.ok((res->>'closed_day')::boolean AND res->>'new_shift_id' IS NULL, 'last shift closes the day');
  PERFORM pg_temp.ok(NOT EXISTS (SELECT 1 FROM cm_shifts WHERE status = 'open'), 'no open shift after close');
  PERFORM pg_temp.expect_err(format($q$SELECT cm_handover(gen_random_uuid(), %L, %L, %L, '[]', NULL, 0, 0, '{}', '[]', false)$q$, sh3, s1, s2), 'CM:NO_OPEN_SHIFT', 'a closed shift cannot be handed over again');

  -- Back guard on DELETE: deleting CM stock with Display on the shelf is refused; with none, allowed.
  PERFORM pg_temp.expect_err(format($q$DELETE FROM location_stock WHERE location_id = %L AND product_id = %L$q$, cm, a), 'CM:BACK_SHORT', 'delete cannot take Display stock');
  DELETE FROM location_stock WHERE location_id = cm AND product_id = b;
  PERFORM pg_temp.ok((SELECT back_qty FROM cm_stock_zones WHERE product_id=b) = 0, 'delete of a SKU with nothing on display moves BACK to 0');

  SELECT COUNT(*) INTO n FROM location_stock ls LEFT JOIN cm_stock_zones z ON z.product_id = ls.product_id
  WHERE ls.location_id = cm AND (z.product_id IS NULL OR ls.quantity <> z.display_qty + z.back_qty);
  PERFORM pg_temp.ok(n = 0, 'invariant holds at the end');
  RAISE NOTICE 'ALL CM SCENARIO CHECKS PASSED (handover flow)';
END $t$;
