# Patient self-reported rehabilitation execution

`POST /api/rehabilitation/plans/{plan_id}/patient-feedback` accepts a client UUID,
the exact published `version_id` and `prescription_item_id`, self-reported
`execution_status` (`completed`, `partial`, `not_done`), `feelings`, and an
explicitly timezone-aware `performed_at`. The report is a patient's statement;
it does not update the plan's exercise counters, adherence, clinical assessment,
or diagnosis. Historical progress is not copied into this stream.

Only the authenticated patient can submit. The transaction rechecks plan ownership and self access: the same active patient account in legacy mode, a verified patient-account link in canonical mode. Clinicians cannot impersonate the patient. An accountless patient is not a login identity.

[Episode context](app/episodes/context.py) counts reports for this plan and patient, not all of the patient's activity. Two consecutive 14-day windows end before today (Asia/Shanghai). Counts, verified events and pending verification are separate facts. A [brief review](docs/structure.md) neither verifies feedback nor accepts a cycle.

New submissions require the parent's current publication pointer, a published
`patient_publication` version belonging to that plan and patient, and an item
present in that version's frozen `items_snapshot`. A version change requires the
patient to refresh and reconfirm. Cancellation, archive, withdrawal and a recorded
clinical closure (`completion`) prevent new submissions. Older plans with only
`status=completed` can still accept recollections against a current publication.
Authorized users retain access to historical reports, including after withdrawal.
Every historical reference is checked against its frozen publication and item.

`rehab_execution_events` is the only report store. New reports use
`event_type=patient_report`, `schema_version=1` and the protected stored event key
`patient-report:<account-id>:<client-uuid>`. General execution-event APIs reject
this namespace and do not accept a client-selected event type. Listing patient
reports requires matching patient, account, explicit report type and schema;
old generic events are not presented as patient feedback.

The unique `(plan_id,event_id)` index is mandatory. Its creation or validation
failure stops writes; there is no read-before-insert fallback. Payloads are
normalized and hashed. A matching request returns the original record; the same
key with changed content returns conflict. A successful request can be replayed
after a new version is published, because a replay does not create new feedback.

The same replay rule applies after clinical closure. A committed report or
supplement may include `pose_binding_pending: true`. Show the saved receipt and
offer to refresh the video analysis. Retrying the same event keeps its original
identity. Never submit a second report to retry video processing.

An authorized `GET …/patient-feedback/{feedback_id}/pose-analyses` can repair a
missing association using the frozen exercise. For a missing analysis job it
checks the plan, patient, exact report or supplement event and original file
before scheduling work. A missing file leaves that video pending. Only results
matching the patient, feedback and prescription item are shown. Completion
checks the evaluation context again in case an association changed while video
processing was under way. This technical recovery does not perform clinical review.

Writes use MongoDB snapshot/majority transactions. Real internal `_access_fence`
writes on accounts and `_publication_fence` writes on the parent plan cause
concurrent deactivation, ownership or publication changes to conflict and be
rechecked. Plan business revisions and update timestamps are not changed.
These internal writes are visible to Mongo change streams. Event insertion and
the internal fences commit or roll back together. No standalone sequential-write
fallback is supported.

The list endpoint has server-side pagination and a true total. Responses are
explicit field projections, use UTC timestamps, and carry `Cache-Control:
no-store`. UI rendering must treat all patient text as untrusted text.

For isolated replica-set verification:

```bash
DEBUG=false PYTHONPATH=backend \
REHAB_TEST_PATIENT_FEEDBACK_URI='mongodb://127.0.0.1:<isolated-port>/?directConnection=true' \
backend/.venv/bin/python -m pytest -q backend/tests/test_rehab_patient_feedback.py
```

Never point this suite at a shared or production database.
