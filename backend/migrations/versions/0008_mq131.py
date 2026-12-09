"""measurements.mq131_adc (ozone sensor, schema 1.1)

Revision ID: 0008
Revises: 0007
"""
from alembic import op
import sqlalchemy as sa

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("measurements") as b:
        b.add_column(sa.Column("mq131_adc", sa.Integer(), nullable=True))


def downgrade():
    with op.batch_alter_table("measurements") as b:
        b.drop_column("mq131_adc")
