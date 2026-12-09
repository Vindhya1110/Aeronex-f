"""users: official access requests (status, email, department, employee_id, requested_at)

Revision ID: 0007
Revises: 0006
"""
from alembic import op
import sqlalchemy as sa

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("users") as b:
        b.add_column(sa.Column("status", sa.String(10), nullable=False, server_default="active"))
        b.add_column(sa.Column("email", sa.String(120), nullable=True))
        b.add_column(sa.Column("department", sa.String(120), nullable=True))
        b.add_column(sa.Column("employee_id", sa.String(40), nullable=True))
        b.add_column(sa.Column("requested_at", sa.DateTime(timezone=True), nullable=True))


def downgrade():
    with op.batch_alter_table("users") as b:
        for c in ("requested_at", "employee_id", "department", "email", "status"):
            b.drop_column(c)
