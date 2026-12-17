"""Saved data for the signed-in user, other than bookings."""

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func
from sqlalchemy.dialects.mysql import insert as mysql_insert
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from app.db import get_db, mysql_errno
from app.deps import get_current_user
from app.models import Favourite, SavedPassenger, SearchHistory, Station, User, UserPreference
from app.schemas import (
    FavouriteIn,
    FavouriteOut,
    PreferenceIn,
    PreferenceOut,
    SavedPassengerIn,
    SavedPassengerOut,
    SearchHistoryIn,
    SearchHistoryOut,
)
from app.station_names import station_for

router = APIRouter(prefix="/me", tags=["me"])

HISTORY_LIMIT = 6


def _known_station(db: Session, text: str) -> Station:
    station = station_for(db, text)
    if station is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unknown station: {text}")
    return station


def _lock_history(db: Session, user_id: int) -> None:
    # A new route has no history row to lock. Serialise replace and clear on
    # the account row so other accounts remain independent.
    db.query(User.id).filter(User.id == user_id).with_for_update().one()


@router.get("/passengers", response_model=list[SavedPassengerOut])
def list_passengers(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> list[SavedPassenger]:
    return db.query(SavedPassenger).filter(SavedPassenger.user_id == user.id).order_by(SavedPassenger.id).all()


@router.post("/passengers", response_model=SavedPassengerOut, status_code=status.HTTP_201_CREATED)
def add_passenger(
    body: SavedPassengerIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SavedPassengerOut:
    name = body.name
    matching = db.query(SavedPassenger).filter(
        SavedPassenger.user_id == user.id, func.lower(SavedPassenger.name) == name.lower()
    )
    existing = matching.first()
    if existing is not None:
        return SavedPassengerOut.model_validate(existing)
    passenger = SavedPassenger(user_id=user.id, name=name)
    db.add(passenger)
    try:
        db.flush()
        result = SavedPassengerOut.model_validate(passenger)
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        existing = matching.first()
        if existing is None:
            raise
        return SavedPassengerOut.model_validate(existing)


@router.delete("/passengers/{passenger_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_passenger(
    passenger_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> None:
    passenger = db.get(SavedPassenger, passenger_id)
    if passenger is None or passenger.user_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Saved passenger not found")
    db.delete(passenger)
    db.commit()


@router.get("/favourites", response_model=list[FavouriteOut])
def list_favourites(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> list[Favourite]:
    return (
        db.query(Favourite)
        .filter(Favourite.user_id == user.id)
        .order_by(Favourite.created_at.desc(), Favourite.id.desc())
        .all()
    )


@router.put("/favourites", response_model=FavouriteOut)
def save_favourite(
    body: FavouriteIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> FavouriteOut:
    origin = _known_station(db, body.origin).code
    destination = _known_station(db, body.destination).code
    code = body.train_code.strip().upper()
    matching = db.query(Favourite).filter_by(
        user_id=user.id, train_code=code, origin=origin, destination=destination
    )
    existing = matching.first()
    if existing is not None:
        return FavouriteOut.model_validate(existing)
    favourite = Favourite(user_id=user.id, train_code=code, origin=origin, destination=destination)
    db.add(favourite)
    try:
        db.flush()
        result = FavouriteOut.model_validate(favourite)
        db.commit()
        return result
    except IntegrityError:
        db.rollback()
        existing = matching.first()
        if existing is None:
            raise
        return FavouriteOut.model_validate(existing)


@router.delete("/favourites", status_code=status.HTTP_204_NO_CONTENT)
def remove_favourite(
    body: FavouriteIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> None:
    origin = _known_station(db, body.origin).code
    destination = _known_station(db, body.destination).code
    favourite = (
        db.query(Favourite)
        .filter(
            Favourite.user_id == user.id,
            Favourite.train_code == body.train_code.strip().upper(),
            Favourite.origin == origin,
            Favourite.destination == destination,
        )
        .first()
    )
    if favourite is not None:
        db.delete(favourite)
        db.commit()


@router.get("/search-history", response_model=list[SearchHistoryOut])
def list_history(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> list[SearchHistoryOut]:
    rows = (
        db.query(SearchHistory)
        .filter(SearchHistory.user_id == user.id)
        .order_by(SearchHistory.searched_at.desc(), SearchHistory.id.desc())
        .limit(HISTORY_LIMIT)
        .all()
    )
    return [
        SearchHistoryOut(origin=row.origin, destination=row.destination, date=row.travel_date, at=row.searched_at)
        for row in rows
    ]


@router.post("/search-history", response_model=list[SearchHistoryOut], status_code=status.HTTP_201_CREATED)
def add_history(
    body: SearchHistoryIn,
    response: Response,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[SearchHistoryOut]:
    origin = _known_station(db, body.origin).code
    destination = _known_station(db, body.destination).code
    _lock_history(db, user.id)
    # Also collapse duplicates left by older concurrent saves.
    replaced = db.query(SearchHistory).filter_by(
        user_id=user.id, origin=origin, destination=destination
    ).delete(synchronize_session=False)
    db.add(SearchHistory(user_id=user.id, origin=origin, destination=destination, travel_date=body.date))
    db.flush()
    recent = list_history(db, user)
    db.commit()
    response.status_code = status.HTTP_200_OK if replaced else status.HTTP_201_CREATED
    return recent


@router.delete("/search-history", status_code=status.HTTP_204_NO_CONTENT)
def clear_history(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> None:
    _lock_history(db, user.id)
    db.query(SearchHistory).filter(SearchHistory.user_id == user.id).delete()
    db.commit()


@router.get("/preferences", response_model=PreferenceOut | None)
def get_preferences(db: Session = Depends(get_db), user: User = Depends(get_current_user)) -> UserPreference | None:
    return db.get(UserPreference, user.id)


@router.put("/preferences", response_model=PreferenceOut)
def save_preferences(
    body: PreferenceIn,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
) -> PreferenceOut:
    origin = _known_station(db, body.origin).code
    destination = _known_station(db, body.destination).code
    values = {"user_id": user.id, "origin": origin, "destination": destination}
    if db.get_bind().dialect.name == "mysql":
        stmt = mysql_insert(UserPreference).values(**values).on_duplicate_key_update(
            origin=origin, destination=destination
        )
        for attempt in range(3):
            try:
                db.execute(stmt)
                db.commit()
                break
            except OperationalError as exc:
                db.rollback()
                if attempt == 2 or mysql_errno(exc) not in (1205, 1213):
                    raise
    else:
        db.merge(UserPreference(**values))
        db.commit()
    # After commit a later request may already have replaced this pair.
    return PreferenceOut(origin=origin, destination=destination)
