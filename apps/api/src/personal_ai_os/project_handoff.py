from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

from .db import Database
from .project_state import ProjectStateService
from .project_workflow import ProjectWorkflowService


HandoffMode = Literal["compact", "full"]

MAX_COMPACT_STATES = 20
MAX_COMPACT_EXPERIENCES = 20
MAX_COMPACT_WORKFLOWS = 10
MAX_FULL_STATES = 200
MAX_FULL_EXPERIENCES = 200
MAX_FULL_WORKFLOWS = 100


class ProjectHandoffService:
    """Build bounded, read-only project handoff snapshots from private continuity state.

    Handoffs reuse the existing project-scoped state/workflow stores. They do not copy provider
    sessions, state history, workflow transition evidence, credentials, or generic Memory records.
    """

    def __init__(
        self,
        audit_database: Database,
        *,
        data_dir: Path | None = None,
        tenant_id: str | None = None,
    ) -> None:
        self.state = ProjectStateService(
            audit_database,
            data_dir=data_dir,
            tenant_id=tenant_id,
        )
        self.workflow = ProjectWorkflowService(
            audit_database,
            data_dir=data_dir,
            tenant_id=tenant_id,
        )

    @staticmethod
    def _compact_state(item: dict[str, Any]) -> dict[str, Any]:
        return {
            "namespace": item["namespace"],
            "key": item["key"],
            "value": item["value"],
            "version": item["version"],
            "status": item["status"],
            "updated_at": item["updated_at"],
        }

    @staticmethod
    def _compact_experience(item: dict[str, Any]) -> dict[str, Any]:
        return {
            "namespace": item["namespace"],
            "text": item["text"],
            "confidence": item["confidence"],
            "created_at": item["created_at"],
        }

    @staticmethod
    def _compact_workflow(item: dict[str, Any]) -> dict[str, Any]:
        return {
            "workflow_id": item["workflow_id"],
            "run_key": item["run_key"],
            "completed_steps": item["completed_steps"],
            "current_step": item["current_step"],
            "next_step": item["next_step"],
            "version": item["version"],
            "status": item["status"],
            "updated_at": item["updated_at"],
        }

    def build(self, project_id: str, *, mode: HandoffMode = "compact") -> dict[str, Any]:
        if mode == "compact":
            limits = (MAX_COMPACT_STATES, MAX_COMPACT_EXPERIENCES, MAX_COMPACT_WORKFLOWS)
        elif mode == "full":
            limits = (MAX_FULL_STATES, MAX_FULL_EXPERIENCES, MAX_FULL_WORKFLOWS)
        else:
            raise ValueError(f"Unsupported handoff mode: {mode}")
        state_limit, experience_limit, workflow_limit = limits

        # Both stores are in this project database. Finish lazy table creation
        # before BEGIN: the migration helpers use executescript, which can commit.
        with self.state._connect(project_id) as connection:
            self.workflow._migrate(connection)
            connection.execute("BEGIN")
            state_rows = connection.execute(
                "SELECT * FROM current_state ORDER BY namespace, key LIMIT ?", (state_limit,)
            ).fetchall()
            experience_rows = connection.execute(
                "SELECT * FROM experiences ORDER BY created_at DESC LIMIT ?", (experience_limit,)
            ).fetchall()
            workflow_rows = connection.execute(
                "SELECT * FROM workflows ORDER BY updated_at DESC LIMIT ?",
                (workflow_limit,),
            ).fetchall()
            inventory = connection.execute(
                """SELECT (SELECT COUNT(*) FROM current_state) AS states,
                          (SELECT COUNT(*) FROM experiences) AS experiences,
                          COUNT(*) AS workflows,
                          COUNT(CASE WHEN status = 'active' THEN 1 END) AS active,
                          COUNT(CASE WHEN status = 'completed' THEN 1 END) AS completed
                   FROM workflows"""
            ).fetchone()

        selected_states = [self.state._state_from_row(row) for row in state_rows]
        selected_experiences = [dict(row) for row in experience_rows]
        selected_workflows = [self.workflow._row_to_workflow(row) for row in workflow_rows]
        if mode == "compact":
            selected_states = [self._compact_state(item) for item in selected_states]
            selected_experiences = [self._compact_experience(item) for item in selected_experiences]
            selected_workflows = [self._compact_workflow(item) for item in selected_workflows]

        counts = {key: inventory[key] for key in ("states", "experiences", "workflows")}
        truncated = (
            counts["states"] > state_limit
            or counts["experiences"] > experience_limit
            or counts["workflows"] > workflow_limit
        )
        # This is a read-only inventory of recorded workflow positions, not a claim
        # that tasks or real-world side effects have been independently verified.
        resume = {
            "recorded_workflows": {
                "active": inventory["active"],
                "completed": inventory["completed"],
                "other": counts["workflows"] - inventory["active"] - inventory["completed"],
            },
            "next_steps": [
                {
                    "workflow_id": item["workflow_id"],
                    "run_key": item["run_key"],
                    "next_step": item["next_step"],
                    "version": item["version"],
                }
                for item in selected_workflows
                if item["status"] == "active" and item["next_step"] is not None
            ],
            "coverage": "partial" if truncated else "complete",
        }
        return {
            "project_id": project_id,
            "mode": mode,
            "resume": resume,
            "counts": counts,
            "truncated": truncated,
            "states": selected_states,
            "experiences": selected_experiences,
            "workflows": selected_workflows,
        }
