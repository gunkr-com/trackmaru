-- 0005_metrics_v2_definition_annotation: installs the metrics_version 2 definition marker (contracts/README change
-- rule 3, docs/ADR.md ADR-018). MET-16 now counts only snapshots from SDK builds registered for scroll sampling 2.
-- Additive only: one automatic annotation (created_by null) for each site that exists and is not deleted when this
-- migration runs. `at` is the time the SERVER definition was installed (this migration), not the time any site's
-- SDK changed. No event, site or existing annotation is modified; sites created later get nothing.
insert into annotations (annotation_id, site_id, at, kind, text, created_by, created_at)
select gen_random_uuid(), s.site_id, now(), 'definition_change',
       '서버 MET-16 v2 정의 설치: 등록된 SDK 0.2.0 표본만 집계하며 이전·미상 표본은 제외 수로 표시. 사이트 SDK 전환 시각은 아님.',
       null, now()
from sites s
where s.deleted_at is null;
