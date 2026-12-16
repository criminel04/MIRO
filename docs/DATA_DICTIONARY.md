# Data dictionary

Generated from `apps/api/src/schema.ts`. All tenant tables additionally carry `id`, `tenant_id`, `version` (optimistic concurrency), `created_at`, `updated_at`; soft-deleted tables carry `deleted_at`. Flags: **soft** = soft delete, **immutable** = append-only/versioned (no API update/delete), **branch** = Branch Manager sees own branch only, **portal** = exposed through portal endpoints.

## company

### `branches` — soft

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| code | text |  |  |
| address | text |  |  |
| country | text |  |  |
| timezone | text |  |  |
| currency | text |  |  |

### `departments`

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| branch_id | id |  | → branches |

### `employees` — soft, branch

| column | type | required | notes |
|---|---|---|---|
| full_name | text | yes |  |
| user_id | text |  |  |
| branch_id | id |  | → branches |
| department_id | id |  | → departments |
| role_title | text |  |  |
| hourly_cost | integer |  |  |
| email | text |  |  |
| phone | text |  |  |
| status | enum | yes | active \| inactive (default active) |

### `crews` — branch

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| branch_id | id |  | → branches |
| lead_employee_id | id |  | → employees |
| size | integer |  |  (default 2) |
| capacity_hours_per_day | real |  |  (default 8) |

### `crew_members`

| column | type | required | notes |
|---|---|---|---|
| crew_id | id | yes | → crews |
| employee_id | id | yes | → employees |

### `crew_availability`

| column | type | required | notes |
|---|---|---|---|
| crew_id | id | yes | → crews |
| on_date | date | yes |  |
| available_hours | real | yes |  |

### `announcements`

| column | type | required | notes |
|---|---|---|---|
| title | text | yes |  |
| body | text | yes |  |
| audience | text |  |  (default all) |
| published_at | timestamp |  |  |

### `approval_rules`

| column | type | required | notes |
|---|---|---|---|
| entity_type | enum | yes | estimate \| contract \| expense \| purchase_order \| change_order |
| threshold | integer | yes |  |
| approver_role_id | id | yes | → roles |

### `approvals` — no-delete

| column | type | required | notes |
|---|---|---|---|
| entity_type | text | yes |  |
| entity_id | text | yes |  |
| requested_by | text | yes |  |
| status | enum | yes | pending \| approved \| rejected (default pending) |
| amount | integer |  |  |
| decided_by | text |  |  |
| decided_at | timestamp |  |  |
| note | text |  |  |
| required_role_id | id |  | → roles |

### `tags`

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |

### `entity_tags`

| column | type | required | notes |
|---|---|---|---|
| tag_id | id | yes | → tags |
| entity_type | text | yes |  |
| entity_id | text | yes |  |

### `notifications`

| column | type | required | notes |
|---|---|---|---|
| user_id | text | yes |  |
| title | text | yes |  |
| body | text |  |  |
| link | text |  |  |
| kind | text |  |  (default info) |
| read_at | timestamp |  |  |

### `saved_views`

| column | type | required | notes |
|---|---|---|---|
| user_id | text | yes |  |
| entity | text | yes |  |
| name | text | yes |  |
| filters | json |  |  |

## analytics

### `saved_reports`

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| report_type | text | yes |  |
| params | json |  |  |
| created_by_user | text |  |  |

## crm

### `customers` — soft, branch, portal

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| type | enum | yes | company \| individual \| property_manager \| hoa (default company) |
| parent_customer_id | id |  | → customers |
| status | enum | yes | prospect \| active \| inactive \| lost (default prospect) |
| segment | text |  |  |
| source | text |  |  |
| billing_address | text |  |  |
| tax_id | text |  |  |
| branch_id | id |  | → branches |
| is_demo | boolean |  |  (default 0) |

### `contacts` — soft

| column | type | required | notes |
|---|---|---|---|
| customer_id | id | yes | → customers |
| name | text | yes |  |
| email | text |  |  |
| phone | text |  |  |
| role_title | text |  |  |
| is_primary | boolean |  |  (default 0) |
| portal_user_id | text |  |  |

### `leads` — soft

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| company | text |  |  |
| email | text |  |  |
| phone | text |  |  |
| source | text |  |  |
| status | enum | yes | new \| contacted \| qualified \| converted \| disqualified (default new) |
| score | integer |  |  (default 0) |
| score_reason | text |  |  |
| owner_user_id | text |  |  |
| converted_customer_id | id |  | → customers |
| estimated_value | integer |  |  |
| property_count | integer |  |  |

### `pipeline_stages`

| column | type | required | notes |
|---|---|---|---|
| pipeline | text |  |  (default default) |
| name | text | yes |  |
| position | integer | yes |  |
| probability_pct | integer |  |  (default 0) |
| is_won | boolean |  |  (default 0) |
| is_lost | boolean |  |  (default 0) |

### `opportunities` — soft

| column | type | required | notes |
|---|---|---|---|
| customer_id | id | yes | → customers |
| name | text | yes |  |
| stage_id | id |  | → pipeline-stages |
| value | integer |  |  (default 0) |
| expected_close | date |  |  |
| owner_user_id | text |  |  |
| status | enum | yes | open \| won \| lost (default open) |
| lost_reason | text |  |  |
| lost_to_price | boolean |  |  (default 0) |
| source | text |  |  |
| estimate_id | id |  | → estimates |
| closed_at | timestamp |  |  |

### `activities`

| column | type | required | notes |
|---|---|---|---|
| customer_id | id |  | → customers |
| opportunity_id | id |  | → opportunities |
| type | enum | yes | call \| meeting \| note \| email \| task |
| subject | text | yes |  |
| body | text |  |  |
| due_at | timestamp |  |  |
| done | boolean |  |  (default 0) |
| user_id | text |  |  |

### `communications`

| column | type | required | notes |
|---|---|---|---|
| customer_id | id | yes | → customers |
| channel | enum | yes | email \| sms \| call \| portal \| meeting |
| direction | enum | yes | in \| out |
| subject | text |  |  |
| body | text |  |  |
| occurred_at | timestamp | yes |  |

### `support_tickets` — portal

| column | type | required | notes |
|---|---|---|---|
| customer_id | id |  | → customers |
| subject | text | yes |  |
| body | text |  |  |
| status | enum | yes | open \| pending \| resolved \| closed (default open) |
| priority | enum |  | low \| normal \| high \| urgent (default normal) |
| assigned_user_id | text |  |  |
| source | enum |  | portal \| internal (default internal) |

## catalog

### `service_categories`

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |

### `services` — soft

| column | type | required | notes |
|---|---|---|---|
| category_id | id |  | → service-categories |
| name | text | yes |  |
| unit | text | yes |  |
| surface_type | text |  |  |
| description | text |  |  |
| is_active | boolean |  |  (default 1) |
| equipment_notes | text |  |  |

### `rate_cards`

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| branch_id | id |  | → branches |
| crew_id | id |  | → crews |
| currency | text |  |  (default USD) |
| is_default | boolean |  |  (default 0) |
| status | enum | yes | active \| archived (default active) |

### `rate_versions` — immutable

| column | type | required | notes |
|---|---|---|---|
| rate_card_id | id | yes | → rate-cards |
| version_no | integer | yes |  |
| effective_from | date | yes |  |
| reason | text |  |  |
| created_by_user | text |  |  |
| area_unit | enum |  | sq ft \| sq m (default sq ft) |
| distance_unit | enum |  | miles \| km (default miles) |
| crew_size | real | yes |  |
| labor_rate | real | yes |  |
| employer_pct | real | yes |  |
| hours_per_crew_day | real | yes |  |
| crew_day_round_step | real |  |  (default 0.5) |
| pay_travel_time | boolean |  |  (default 1) |
| travel_cost_per_unit | real | yes |  |
| travel_speed | real | yes |  |
| mobilization_fee | real | yes |  |
| machines | real | yes |  |
| fuel_per_machine_hour | real | yes |  |
| wear_per_machine_hour | real | yes |  |
| overhead_pct | real | yes |  |
| overhead_fixed_per_job | real | yes |  |
| overhead_fixed_per_crew_day | real | yes |  |
| contingency_pct | real | yes |  |
| min_margin | real | yes |  |
| conservative_margin | real | yes |  |
| target_margin | real | yes |  |
| premium_margin | real | yes |  |
| min_job_charge | real | yes |  |
| round_step | real | yes |  |
| tax_rate | real |  |  (default 0) |

### `rate_items` — immutable

| column | type | required | notes |
|---|---|---|---|
| rate_version_id | id | yes | → rate-versions |
| service_id | id | yes | → services |
| production_rate | real | yes |  |
| crew_override | real |  |  |
| labor_rate_override | real |  |  |
| chemical_per_unit | real |  |  (default 0) |
| consumable_per_unit | real |  |  (default 0) |
| min_charge | integer |  |  |

### `rate_factors` — immutable

| column | type | required | notes |
|---|---|---|---|
| rate_version_id | id | yes | → rate-versions |
| dimension | enum | yes | condition \| access \| height \| obstruction |
| label | text | yes |  |
| factor | real | yes |  |

## sites

### `properties` — soft, branch, portal

| column | type | required | notes |
|---|---|---|---|
| customer_id | id | yes | → customers |
| name | text | yes |  |
| address | text |  |  |
| city | text |  |  |
| region | text |  |  |
| postal_code | text |  |  |
| country | text |  |  |
| lat | real |  |  |
| lon | real |  |  |
| property_type | text |  |  |
| branch_id | id |  | → branches |
| access_notes | text |  |  |
| water_notes | text |  |  |
| drainage_notes | text |  |  |
| runoff_reclaim_required | boolean |  |  (default 0) |
| work_hours_restriction | text |  |  |
| noise_restriction | text |  |  |
| parking_restriction | text |  |  |
| insurance_coi_required | boolean |  |  (default 0) |
| distance_from_depot | real |  |  (default 0) |
| is_demo | boolean |  |  (default 0) |

### `buildings` — soft

| column | type | required | notes |
|---|---|---|---|
| property_id | id | yes | → properties |
| name | text | yes |  |
| floors | integer |  |  |
| height_m | real |  |  |
| notes | text |  |  |

### `zones` — soft

| column | type | required | notes |
|---|---|---|---|
| property_id | id | yes | → properties |
| building_id | id |  | → buildings |
| name | text | yes |  |
| service_id | id |  | → services |
| quantity | real |  |  |
| unit | text |  |  |
| surface_type | text |  |  |
| condition | text |  |  |
| access | text |  |  |
| height_req | text |  |  |
| obstruction | text |  |  |
| water_ok | boolean |  |  |
| setup_hours | real |  |  (default 0) |
| teardown_hours | real |  |  (default 0) |
| additional_hours | real |  |  (default 0) |
| option_name | text |  |  |
| measured_method | enum |  | manual \| calibrated_plan \| provider (default manual) |
| uncertainty_pct | real |  |  |
| verified | boolean |  |  (default 0) |
| verified_by | text |  |  |
| notes | text |  |  |

### `zone_measurements` — immutable

| column | type | required | notes |
|---|---|---|---|
| zone_id | id | yes | → zones |
| quantity | real | yes |  |
| unit | text | yes |  |
| method | enum | yes | manual \| calibrated_plan \| provider |
| uncertainty_pct | real |  |  |
| by_user | text |  |  |
| note | text |  |  |

### `site_inspections` — portal

| column | type | required | notes |
|---|---|---|---|
| property_id | id | yes | → properties |
| inspector_user_id | text |  |  |
| inspected_at | timestamp |  |  |
| status | enum | yes | draft \| complete (default draft) |
| summary | text |  |  |

### `inspection_items`

| column | type | required | notes |
|---|---|---|---|
| inspection_id | id | yes | → site-inspections |
| section | text |  |  |
| item | text | yes |  |
| status | enum | yes | done \| na \| not_done \| unknown (default unknown) |
| note | text |  |  |

### `site_risks`

| column | type | required | notes |
|---|---|---|---|
| property_id | id | yes | → properties |
| description | text | yes |  |
| likelihood | enum |  | low \| medium \| high (default medium) |
| cost_effect | integer |  |  |
| time_effect_hours | real |  |  |
| mitigation | text |  |  |
| status | enum |  | open \| mitigated \| accepted (default open) |

### `evidence` — portal

| column | type | required | notes |
|---|---|---|---|
| property_id | id |  | → properties |
| zone_id | id |  | → zones |
| inspection_id | id |  | → site-inspections |
| job_id | id |  | → jobs |
| document_id | id | yes | → documents |
| kind | enum | yes | photo \| video \| plan \| doc |
| caption | text |  |  |
| before_after | enum |  | before \| after \| none (default none) |
| approved_for_customer | boolean |  |  (default 0) |

## documents

### `documents` — soft, portal

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| category | text |  |  |
| mime | text |  |  |
| size | integer |  |  |
| storage_key | text |  |  |
| sha256 | text |  |  |
| classification | enum |  | internal \| customer_visible \| confidential (default internal) |
| expires_on | date |  |  |
| uploaded_by | text |  |  |
| scan_status | enum |  | pending \| clean \| infected \| skipped (default pending) |
| customer_id | id |  | → customers |
| approval_status | enum |  | draft \| in_review \| approved (default draft) |

### `document_access_log` — immutable

| column | type | required | notes |
|---|---|---|---|
| document_id | id | yes | → documents |
| user_id | text |  |  |
| action | text | yes |  |

## estimating

### `estimates` — soft, branch

| column | type | required | notes |
|---|---|---|---|
| number | text | yes |  |
| customer_id | id | yes | → customers |
| opportunity_id | text |  |  |
| title | text |  |  |
| status | enum | yes | draft \| pending_approval \| approved \| sent \| won \| lost \| expired \| cancelled (default draft) |
| due_date | date |  |  |
| rfp_ref | text |  |  |
| rate_card_id | id |  | → rate-cards |
| rate_version_id | id |  | → rate-versions |
| current_version_no | integer |  |  (default 0) |
| selected_scenario | enum |  | conservative \| target \| premium \| manual \| competitor \| custom (default target) |
| manual_price | integer |  |  |
| competitor_price | integer |  |  |
| custom_margin | real |  |  |
| branch_id | id |  | → branches |
| owner_user_id | text |  |  |
| is_template | boolean |  |  (default 0) |
| follow_up_on | date |  |  |
| lost_reason | text |  |  |
| available_crew_days | real |  |  |

### `estimate_properties`

| column | type | required | notes |
|---|---|---|---|
| estimate_id | id | yes | → estimates |
| property_id | id | yes | → properties |
| distance_one_way | real |  |  (default 0) |
| trips_override | integer |  |  |
| crew_override | real |  |  |

### `estimate_zone_lines`

| column | type | required | notes |
|---|---|---|---|
| estimate_id | id | yes | → estimates |
| estimate_property_id | id | yes | → estimate-properties |
| zone_id | id |  | → zones |
| name | text | yes |  |
| service_id | id | yes | → services |
| quantity | real |  |  |
| unit | text |  |  |
| condition | text |  |  |
| access | text |  |  |
| height_req | text |  |  |
| obstruction | text |  |  |
| water_ok | boolean |  |  |
| setup_hours | real |  |  (default 0) |
| teardown_hours | real |  |  (default 0) |
| additional_hours | real |  |  (default 0) |
| option_name | text |  |  (default Basic) |

### `estimate_extra_lines`

| column | type | required | notes |
|---|---|---|---|
| estimate_id | id | yes | → estimates |
| label | text | yes |  |
| category | enum | yes | chemical \| consumable \| rental \| other |
| quantity | real | yes |  |
| unit_rate | real | yes |  |

### `estimate_versions` — immutable

| column | type | required | notes |
|---|---|---|---|
| estimate_id | id | yes | → estimates |
| version_no | integer | yes |  |
| rate_version_id | id | yes | → rate-versions |
| engine_version | text | yes |  |
| input_hash | text | yes |  |
| input_snapshot | json | yes |  |
| result_snapshot | json | yes |  |
| total_cost | integer | yes |  |
| direct_cost | integer | yes |  |
| overhead | integer | yes |  |
| contingency | integer | yes |  |
| target_price | integer | yes |  |
| minimum_quote | integer | yes |  |
| selected_price | integer | yes |  |
| health_verdict | text | yes |  |
| reason | text |  |  |
| created_by_user | text |  |  |

### `bid_analyses` — immutable

| column | type | required | notes |
|---|---|---|---|
| estimate_version_id | id | yes | → estimate-versions |
| kind | enum | yes | sensitivity \| breakeven \| competitor \| advice \| multiyear |
| payload | json | yes |  |

## proposals

### `exclusions_library`

| column | type | required | notes |
|---|---|---|---|
| kind | enum | yes | inclusion \| exclusion \| assumption |
| text | text | yes |  |
| service_id | id |  | → services |

### `proposal_templates`

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| body_html | text | yes |  |
| is_default | boolean |  |  (default 0) |
| brand_note | text |  |  |

### `proposals` — soft, portal

| column | type | required | notes |
|---|---|---|---|
| estimate_id | id | yes | → estimates |
| estimate_version_no | integer | yes |  |
| number | text | yes |  |
| customer_id | id | yes | → customers |
| template_id | id |  | → proposal-templates |
| title | text |  |  |
| status | enum | yes | draft \| in_review \| approved \| sent \| accepted \| rejected \| revision_requested \| expired (default draft) |
| valid_until | date |  |  |
| terms | text |  |  |
| current_version_no | integer |  |  (default 0) |
| decided_by_portal_user | text |  |  |
| decision_note | text |  |  |

### `proposal_options` — portal

| column | type | required | notes |
|---|---|---|---|
| proposal_id | id | yes | → proposals |
| name | enum | yes | Basic \| Standard \| Premium \| Custom |
| description | text |  |  |
| price | integer | yes |  |
| cost | integer |  |  |

### `proposal_option_zones`

| column | type | required | notes |
|---|---|---|---|
| option_id | id | yes | → proposal-options |
| estimate_zone_line_id | id | yes | → estimate-zone-lines |

### `proposal_versions` — immutable, portal

| column | type | required | notes |
|---|---|---|---|
| proposal_id | id | yes | → proposals |
| version_no | integer | yes |  |
| html | text | yes |  |
| text_content | text | yes |  |
| privacy_scan | enum | yes | passed \| failed |
| privacy_findings | text |  |  |
| created_by_user | text |  |  |

## contracts

### `contracts` — soft, branch, portal

| column | type | required | notes |
|---|---|---|---|
| number | text | yes |  |
| customer_id | id | yes | → customers |
| estimate_id | id |  | → estimates |
| status | enum | yes | draft \| active \| expired \| terminated \| renewal_pending (default draft) |
| start_date | date |  |  |
| end_date | date |  |  |
| term_months | integer |  |  |
| notice_days | integer |  |  (default 60) |
| renewal_date | date |  |  |
| auto_renew | boolean |  |  (default 0) |
| price_escalator_ppm | integer |  |  (default 0) |
| allocation_rule | enum |  | crew_hours \| area \| direct_cost \| equal \| custom (default crew_hours) |
| floor_margin_ppm | integer |  |  (default 200000) |
| branch_id | id |  | → branches |
| current_scope_version | integer |  |  (default 1) |
| annual_value | integer |  |  (default 0) |

### `contract_properties`

| column | type | required | notes |
|---|---|---|---|
| contract_id | id | yes | → contracts |
| property_id | id | yes | → properties |
| annual_price | integer | yes |  |
| annual_own_cost | integer | yes |  |
| crew_hours | real |  |  (default 0) |
| area | real |  |  (default 0) |
| custom_weight | real |  |  |
| scope_note | text |  |  |
| shared_trip_group | text |  |  |

### `shared_cost_pools`

| column | type | required | notes |
|---|---|---|---|
| contract_id | id | yes | → contracts |
| label | text | yes |  |
| amount | integer | yes |  |

### `cost_growth_assumptions`

| column | type | required | notes |
|---|---|---|---|
| contract_id | id | yes | → contracts |
| category | enum | yes | labor \| materials \| fuel \| equipment \| travel \| other \| overhead \| contingency |
| growth_ppm | integer | yes |  |

### `contract_scope_versions` — immutable

| column | type | required | notes |
|---|---|---|---|
| contract_id | id | yes | → contracts |
| version_no | integer | yes |  |
| summary | text | yes |  |
| effective_from | date |  |  |

### `contract_visits` — portal

| column | type | required | notes |
|---|---|---|---|
| contract_id | id | yes | → contracts |
| property_id | id |  | → properties |
| scope_profile | text |  |  |
| planned_date | date | yes |  |
| status | enum | yes | planned \| scheduled \| done \| skipped (default planned) |
| price | integer |  |  (default 0) |
| job_id | text |  |  |

### `change_orders`

| column | type | required | notes |
|---|---|---|---|
| contract_id | id | yes | → contracts |
| number | text | yes |  |
| description | text | yes |  |
| price_delta | integer | yes |  |
| cost_delta | integer | yes |  |
| status | enum | yes | draft \| pending_approval \| approved \| rejected (default draft) |
| approved_by | text |  |  |

### `contract_amendments` — immutable

| column | type | required | notes |
|---|---|---|---|
| contract_id | id | yes | → contracts |
| summary | text | yes |  |
| effective_date | date |  |  |

## operations

### `jobs` — soft, branch, portal

| column | type | required | notes |
|---|---|---|---|
| number | text | yes |  |
| customer_id | id | yes | → customers |
| property_id | id |  | → properties |
| contract_id | id |  | → contracts |
| estimate_id | id |  | → estimates |
| contract_visit_id | id |  | → contract-visits |
| status | enum | yes | scheduled \| in_progress \| completed \| cancelled \| on_hold (default scheduled) |
| scheduled_start | timestamp |  |  |
| scheduled_end | timestamp |  |  |
| crew_id | id |  | → crews |
| branch_id | id |  | → branches |
| estimated_hours | real |  |  (default 0) |
| estimated_cost | integer |  |  (default 0) |
| price | integer |  |  (default 0) |
| notes | text |  |  |
| completed_at | timestamp |  |  |
| priority | integer |  |  (default 3) |
| work_window_start | text |  |  |
| work_window_end | text |  |  |
| is_demo | boolean |  |  (default 0) |

### `work_orders` — portal

| column | type | required | notes |
|---|---|---|---|
| job_id | id | yes | → jobs |
| number | text | yes |  |
| instructions | text |  |  |
| access_instructions | text |  |  |
| status | enum | yes | open \| in_progress \| done (default open) |

### `work_order_tasks`

| column | type | required | notes |
|---|---|---|---|
| work_order_id | id | yes | → work-orders |
| zone_id | id |  | → zones |
| description | text | yes |  |
| done | boolean |  |  (default 0) |
| position | integer |  |  (default 0) |

### `job_assignments`

| column | type | required | notes |
|---|---|---|---|
| job_id | id | yes | → jobs |
| employee_id | id | yes | → employees |
| role | text |  |  |

### `time_entries`

| column | type | required | notes |
|---|---|---|---|
| job_id | id | yes | → jobs |
| zone_id | id |  | → zones |
| employee_id | id |  | → employees |
| started_at | timestamp |  |  |
| ended_at | timestamp |  |  |
| hours | real | yes |  |
| source | enum |  | timer \| manual (default manual) |
| note | text |  |  |
| client_op_id | text |  |  |

### `job_actuals`

| column | type | required | notes |
|---|---|---|---|
| job_id | id | yes | → jobs |
| actual_hours | real | yes |  |
| actual_labor_cost | integer |  |  (default 0) |
| actual_materials_cost | integer |  |  (default 0) |
| actual_equipment_cost | integer |  |  (default 0) |
| actual_travel_cost | integer |  |  (default 0) |
| actual_other_cost | integer |  |  (default 0) |
| revenue | integer |  |  (default 0) |
| weather_note | text |  |  |
| scope_change | boolean |  |  (default 0) |
| rework_hours | real |  |  (default 0) |
| crew_size | integer |  |  |
| valid_for_learning | boolean |  |  (default 1) |
| exclusion_reason | text |  |  |

### `job_zone_actuals`

| column | type | required | notes |
|---|---|---|---|
| job_id | id | yes | → jobs |
| zone_id | id |  | → zones |
| service_id | id |  | → services |
| surface_type | text |  |  |
| condition | text |  |  |
| estimated_hours | real | yes |  |
| actual_hours | real | yes |  |
| quantity | real |  |  |
| excluded | boolean |  |  (default 0) |
| exclusion_reason | text |  |  |

### `job_incidents`

| column | type | required | notes |
|---|---|---|---|
| job_id | id | yes | → jobs |
| description | text | yes |  |
| severity | enum |  | low \| medium \| high (default low) |
| reported_by | text |  |  |

### `job_quality_inspections`

| column | type | required | notes |
|---|---|---|---|
| job_id | id | yes | → jobs |
| score | integer |  |  |
| passed | boolean |  |  |
| notes | text |  |  |

### `customer_signoffs` — immutable, portal

| column | type | required | notes |
|---|---|---|---|
| job_id | id | yes | → jobs |
| signer_name | text | yes |  |
| signed_at | timestamp | yes |  |
| notes | text |  |  |

## resources

### `suppliers` — soft

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| email | text |  |  |
| phone | text |  |  |
| terms | text |  |  |

### `equipment` — soft, branch

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| category | text |  |  |
| ownership | enum |  | owned \| rented \| leased (default owned) |
| purchase_cost | integer |  |  |
| purchase_date | date |  |  |
| fuel_cost_per_hour | real |  |  (default 0) |
| wear_reserve_per_hour | real |  |  (default 0) |
| hours_total | real |  |  (default 0) |
| service_every_hours | real |  |  |
| next_service_hours | real |  |  |
| branch_id | id |  | → branches |
| status | enum | yes | active \| maintenance \| retired (default active) |

### `equipment_maintenance`

| column | type | required | notes |
|---|---|---|---|
| equipment_id | id | yes | → equipment |
| performed_on | date | yes |  |
| hours_at | real |  |  |
| cost | integer |  |  (default 0) |
| notes | text |  |  |

### `equipment_usage`

| column | type | required | notes |
|---|---|---|---|
| equipment_id | id | yes | → equipment |
| job_id | id |  | → jobs |
| hours | real | yes |  |
| used_on | date |  |  |

### `chemicals` — soft

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| supplier_id | id |  | → suppliers |
| unit | text |  |  |
| cost_per_unit | real |  |  |
| sds_url | text |  |  |
| label_url | text |  |  |
| ppe_notes | text |  |  |
| expires_on | date |  |  |

### `warehouses` — branch

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| branch_id | id |  | → branches |

### `inventory_items` — soft

| column | type | required | notes |
|---|---|---|---|
| sku | text | yes |  |
| name | text | yes |  |
| kind | enum | yes | chemical \| consumable \| equipment_part \| other |
| unit | text | yes |  |
| chemical_id | id |  | → chemicals |
| reorder_threshold | real |  |  (default 0) |
| cost_per_unit | real |  |  (default 0) |

### `stock_levels` — no-delete

| column | type | required | notes |
|---|---|---|---|
| warehouse_id | id | yes | → warehouses |
| item_id | id | yes | → inventory-items |
| quantity | real |  |  (default 0) |

### `inventory_movements` — immutable

| column | type | required | notes |
|---|---|---|---|
| item_id | id | yes | → inventory-items |
| warehouse_id | id | yes | → warehouses |
| kind | enum | yes | receipt \| issue \| transfer_out \| transfer_in \| adjustment |
| quantity | real | yes |  |
| unit_cost | real |  |  |
| job_id | id |  | → jobs |
| ref_id | text |  |  |
| note | text |  |  |

### `purchase_requests`

| column | type | required | notes |
|---|---|---|---|
| item_id | id | yes | → inventory-items |
| quantity | real | yes |  |
| status | enum | yes | open \| approved \| ordered \| rejected (default open) |
| requested_by | text |  |  |
| source | enum |  | manual \| workflow (default manual) |
| idempotency_key | text |  |  |

### `purchase_orders` — branch

| column | type | required | notes |
|---|---|---|---|
| number | text | yes |  |
| supplier_id | id | yes | → suppliers |
| status | enum | yes | draft \| approved \| ordered \| received \| cancelled (default draft) |
| total | integer |  |  (default 0) |
| branch_id | id |  | → branches |

### `purchase_order_lines`

| column | type | required | notes |
|---|---|---|---|
| po_id | id | yes | → purchase-orders |
| item_id | id | yes | → inventory-items |
| quantity | real | yes |  |
| unit_cost | real | yes |  |

### `supplier_invoices`

| column | type | required | notes |
|---|---|---|---|
| supplier_id | id | yes | → suppliers |
| po_id | id |  | → purchase-orders |
| number | text | yes |  |
| amount | integer | yes |  |
| due_date | date |  |  |
| status | enum | yes | open \| paid \| void (default open) |

## finance

### `invoices` — soft, branch, portal

| column | type | required | notes |
|---|---|---|---|
| number | text | yes |  |
| customer_id | id | yes | → customers |
| job_id | id |  | → jobs |
| contract_id | id |  | → contracts |
| estimate_id | id |  | → estimates |
| status | enum | yes | draft \| sent \| partial \| paid \| void \| overdue (default draft) |
| issue_date | date |  |  |
| due_date | date |  |  |
| subtotal | integer |  |  (default 0) |
| tax | integer |  |  (default 0) |
| total | integer |  |  (default 0) |
| is_deposit | boolean |  |  (default 0) |
| currency | text |  |  (default USD) |
| tax_label | text |  |  |
| notes | text |  |  |
| branch_id | id |  | → branches |
| is_demo | boolean |  |  (default 0) |

### `invoice_lines` — portal

| column | type | required | notes |
|---|---|---|---|
| invoice_id | id | yes | → invoices |
| description | text | yes |  |
| quantity | real |  |  (default 1) |
| unit_price | integer | yes |  |
| amount | integer | yes |  |

### `payments` — no-delete, portal

| column | type | required | notes |
|---|---|---|---|
| invoice_id | id | yes | → invoices |
| amount | integer | yes |  |
| method | enum | yes | bank \| card_external \| cash \| check \| other |
| received_on | date | yes |  |
| reference | text |  |  |
| is_test | boolean |  |  (default 0) |

### `expenses` — branch

| column | type | required | notes |
|---|---|---|---|
| category | text | yes |  |
| supplier_id | id |  | → suppliers |
| job_id | id |  | → jobs |
| contract_id | id |  | → contracts |
| property_id | id |  | → properties |
| amount | integer | yes |  |
| incurred_on | date | yes |  |
| branch_id | id |  | → branches |
| crew_id | id |  | → crews |
| note | text |  |  |

### `financial_periods`

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| start_date | date | yes |  |
| end_date | date | yes |  |
| status | enum | yes | open \| closed (default open) |

### `budgets`

| column | type | required | notes |
|---|---|---|---|
| period_id | id | yes | → financial-periods |
| category | text | yes |  |
| branch_id | id |  | → branches |
| amount | integer | yes |  |

## automation

### `workflows`

| column | type | required | notes |
|---|---|---|---|
| name | text | yes |  |
| trigger_type | text | yes |  |
| trigger_config | json |  |  |
| conditions | json |  |  |
| steps | json | yes |  |
| enabled | boolean |  |  (default 1) |
| template_key | text |  |  |

### `workflow_executions` — no-delete

| column | type | required | notes |
|---|---|---|---|
| workflow_id | id | yes | → workflows |
| status | enum | yes | queued \| running \| waiting_approval \| succeeded \| failed \| skipped (default queued) |
| idempotency_key | text | yes |  |
| attempts | integer |  |  (default 0) |
| started_at | timestamp |  |  |
| finished_at | timestamp |  |  |
| error | text |  |  |
| log | json |  |  |
| next_attempt_at | timestamp |  |  |

## integrations

### `integrations`

| column | type | required | notes |
|---|---|---|---|
| provider | text | yes |  |
| kind | text | yes |  |
| status | enum | yes | not_connected \| sandbox \| connected \| error (default not_connected) |
| config | json |  |  |
| last_checked_at | timestamp |  |  |

### `integration_logs` — immutable

| column | type | required | notes |
|---|---|---|---|
| integration_id | id | yes | → integrations |
| direction | enum | yes | in \| out |
| event | text | yes |  |
| ok | boolean | yes |  |
| detail | text |  |  |

### `webhook_subscriptions`

| column | type | required | notes |
|---|---|---|---|
| url | text | yes |  |
| event_types | text | yes |  |
| secret_enc | text | yes |  |
| enabled | boolean |  |  (default 1) |

### `webhook_deliveries` — no-delete

| column | type | required | notes |
|---|---|---|---|
| subscription_id | id | yes | → webhook-subscriptions |
| event_type | text | yes |  |
| event_id | text | yes |  |
| payload | json | yes |  |
| status | enum | yes | pending \| delivered \| failed \| dead (default pending) |
| attempts | integer |  |  (default 0) |
| next_attempt_at | timestamp |  |  |
| response_code | integer |  |  |
| last_error | text |  |  |

## ai

### `ai_settings`

| column | type | required | notes |
|---|---|---|---|
| agent | text | yes |  |
| enabled | boolean |  |  (default 0) |
| provider | text |  |  |

### `ai_requests` — immutable

| column | type | required | notes |
|---|---|---|---|
| agent | text | yes |  |
| user_id | text |  |  |
| prompt_hash | text | yes |  |
| status | enum | yes | pending \| completed \| failed \| refused \| awaiting_approval |
| provider | text |  |  |
| model | text |  |  |
| input_tokens | integer |  |  |
| output_tokens | integer |  |  |
| latency_ms | integer |  |  |
| cost_micros | integer |  |  |
| citations | json |  |  |
| output | text |  |  |
| error | text |  |  |
| is_mock | boolean |  |  (default 0) |

### `ai_approvals` — no-delete

| column | type | required | notes |
|---|---|---|---|
| ai_request_id | id | yes | → ai-requests |
| action_type | text | yes |  |
| payload | json | yes |  |
| status | enum | yes | pending \| approved \| rejected \| executed (default pending) |
| decided_by | text |  |  |

### `rfp_documents`

| column | type | required | notes |
|---|---|---|---|
| document_id | id | yes | → documents |
| title | text | yes |  |
| status | enum | yes | uploaded \| extracted \| reviewed \| converted (default uploaded) |
| full_text | text |  |  |

### `rfp_requirements`

| column | type | required | notes |
|---|---|---|---|
| rfp_id | id | yes | → rfp-documents |
| kind | enum | yes | scope \| site \| due_date \| required_document \| insurance \| commercial \| frequency \| term \| risk \| missing \| question |
| text | text | yes |  |
| source_page | integer | yes |  |
| source_quote | text | yes |  |
| review_status | enum |  | pending \| accepted \| rejected \| edited (default pending) |
| reviewed_by | text |  |  |
| method | enum | yes | rules \| ai |

## sync

### `sync_operations` — no-delete

| column | type | required | notes |
|---|---|---|---|
| device_id | text | yes |  |
| op_id | text | yes |  |
| entity | text | yes |  |
| entity_id | text | yes |  |
| action | enum | yes | create \| update |
| payload | json | yes |  |
| base_version | integer |  |  |
| status | enum | yes | applied \| conflict \| rejected \| resolved |
| conflict_detail | json |  |  |
| resolution | enum |  | keep_server \| keep_client \| merged |

## growth

### `feedback`

| column | type | required | notes |
|---|---|---|---|
| user_id | text |  |  |
| kind | enum | yes | bug \| idea \| praise \| other |
| message | text | yes |  |
| page | text |  |  |

### `usage_events` — immutable

| column | type | required | notes |
|---|---|---|---|
| user_id | text |  |  |
| event | text | yes |  |
| props | json |  |  |

### `onboarding_progress`

| column | type | required | notes |
|---|---|---|---|
| user_id | text | yes |  |
| step | text | yes |  |
| done | boolean |  |  (default 1) |

