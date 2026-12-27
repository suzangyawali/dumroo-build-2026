import asyncio

from agenttrust.database.client import open_database
from agenttrust.settings import Settings


async def main() -> None:
    settings = Settings()
    handle = await open_database(settings)
    try:
        print(f"MongoDB ready; indexes ensured for database '{settings.mongodb_db}'.")
    finally:
        await handle.close()


if __name__ == "__main__":
    asyncio.run(main())
