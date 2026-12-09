"""schema 1.1: measurements.pm1_ugm3 and measurements.gps_satellites (PMS5003 + GPS node)

Revision ID: 0005
Revises: 0004
"""
from alembic import op
import sqlalchemy as sa

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("measurements") as b:
        b.add_column(sa.Column("pm1_ugm3", sa.Float(), nullable=True))
        b.add_column(sa.Column("gps_satellites", sa.Integer(), nullable=True))


def downgrade():
    with op.batch_alter_table("measurements") as b:
        b.drop_column("gps_satellites")
        b.drop_column("pm1_ugm3")
