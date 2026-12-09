"""alerts table (public and official notifications)

Revision ID: 0006
Revises: 0005
"""
from alembic import op
import sqlalchemy as sa

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "alerts",
        sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column("audience", sa.String(10), nullable=False),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("severity", sa.String(10), nullable=False),
        sa.Column("zone_id", sa.String(), sa.ForeignKey("zones.zone_id"), nullable=True),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("cause", sa.String(16), nullable=True),
        sa.Column("confidence", sa.Float(), nullable=True),
        sa.Column("advice", sa.JSON(), nullable=True),
        sa.Column("evidence", sa.JSON(), nullable=True),
        sa.Column("origin", sa.String(16), nullable=False, server_default="unspecified"),
        sa.Column("data_time", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_alerts_audience", "alerts", ["audience"])
    op.create_index("ix_alert_aud_id", "alerts", ["audience", "id"])
    op.create_index("ix_alert_zone_kind", "alerts", ["zone_id", "audience", "kind", "data_time"])


def downgrade():
    op.drop_table("alerts")
